import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const gritEntrypoint = require.resolve("@getgrit/cli/run-grit.js");
const repositoryRoot = path.resolve(import.meta.dir, "../../../../../..");

test("service@1 client lineage accepts native construction and rejects a detached client", async () => {
  const findings = await checkLaw({
    "valid/src/client.ts": `
      import { createRouterClient } from "@orpc/server";
      import { contract } from "./service/contract";
      import { router } from "./service/router.js";
      export { contract };
      export function createClient(options) { return createRouterClient(router, options); }
    `,
    "valid-typed/src/client.ts": `
      import { createRouterClient } from "@orpc/server";
      import { contract } from "./service/contract";
      import { router } from "./service/router.js";
      export { contract };
      export function createClient(options: Options): Client {
        return createRouterClient(router, options);
      }
    `,
    "invalid-incidental-client/src/client.ts": `
      import { createRouterClient } from "@orpc/server";
      import { contract } from "./service/contract";
      import { router } from "./service/router.js";
      export { contract };
      createRouterClient(router, options);
      export function createClient(options) { return createRouterClient(preview, options); }
    `,
    "invalid-client/src/client.ts": `export function createClient(options) { return createRouterClient(preview, options); }`,
  });

  expect(findings).toEqual([
    "invalid-client/src/client.ts",
    "invalid-incidental-client/src/client.ts",
  ]);
}, 30_000);

test("service@8 follows the selected private factory on every exported client path", async () => {
  const source = `
    import { createRouterClient as build, call } from "@orpc/server";
    import { sealService } from "@habitat-ai/sdk/service";
    import { contract } from "./service/contract";
    import { router } from "./service/router.js";
    const other = (build<typeof preview>).bind(undefined, preview);
    const make = (build<typeof router, CallerContext>).bind(undefined, router);
    export function createClient(options) { return make(options); }
    export const serviceRuntimeExport = sealService(definition, {
      contract,
      construct: ({ clients }) => ({
        withInvocation: () => clients.bind({ context, createNativeClient: make }),
      }),
    });
  `;
  const inline = source
    .replace("return make(options)", "return build(router, options)")
    .replace("createNativeClient: make", "createNativeClient: (opts) => build(router, opts)");
  const named = inline.replace("serviceRuntimeExport", "greetingService");
  const actor = (body: string) =>
    body
      .replace("withInvocation: ()", "withInvocation: ({ invocation })")
      .replace("clients.bind({ context,", "clients.bind({ context: () => ({ invocation }),");
  const configured = `
    import { createRouterClient as build } from "@orpc/server";
    import { defineService, sealService, resourceDep } from "@habitat-ai/sdk/service";
    import { contract } from "./service/contract";
    import { router } from "./service/router.js";
    export function createClient(options) { return build(router, options); }
    export function makeReader<R extends Resource>(resource: R) {
      const definition = defineService({ id: "reader", deps: { source: resourceDep(resource) } });
      return sealService(definition, {
        contract,
        construct: ({ clients, deps }) => {
          const ready = project(deps.source);
          return {
            withInvocation: ({ invocation }) => clients.bind({
              context: () => ({ ready, invocation }),
              createNativeClient: (opts) => build(router, opts),
            }),
          };
        },
      });
    }
    export type Reader = ReturnType<typeof makeReader>;
  `;
  const ports = 'import type { Host } from "./service/model/ports/index.js";';
  const requires = (signature: string) =>
    configured.replace("resource: R", `resource: R, ${signature}`);
  const host = (signature: string) => ports + requires(signature) + "export type { Host };";
  const direct = host("host: Host");
  const callback = host("project: (ready: RuntimeResourceValue<R>) => Host");
  const files = {
    "host/src/client.ts": direct,
    "combined/src/client.ts": `
      import type { Controller, Records } from "./service/model/ports/index.js";
      export type { Controller };
      export type { Records };
      ${requires("projectController: () => Controller, records: Records").replace(
        "project(deps.source)",
        "projectController()"
      )}
    `,
    "callback/src/client.ts": callback,
    "invalid-port-value/src/client.ts": direct.replace("export type { Host }", "export { Host }"),
    "invalid-port-pair/src/client.ts": direct.replace(
      "export type { Host }",
      "export type { Host, Secret }"
    ),
    "invalid-renamed-import/src/client.ts": direct.replace(
      "import type { Host }",
      "import type { Secret as Host }"
    ),
    "invalid-callback-nested/src/client.ts": host("project: (input: Other) => () => Host"),
    "invalid-aliased-parameter/src/client.ts": host("host: Hidden") + "type Hidden = Host;",
    "invalid-dto-port/src/client.ts": direct.replace("model/ports", "model/dto"),
    "invalid-alias-port/src/client.ts": direct.replace(
      "export type { Host }",
      "export type { Host as Public }"
    ),
    "invalid-port-barrel/src/client.ts": direct.replace(
      "export type { Host }",
      'export type * from "./service/model/ports/index.js"'
    ),
    "invalid-unused-port/src/client.ts": host("other: Other") + "function decoy(host: Host) {}",
    "invalid-wrapped-port/src/client.ts": host("host: Wrapper<Host>"),
    "invalid-callback-input/src/client.ts": host("project: (input: Host) => Other"),
    "invalid-callback-alias/src/client.ts":
      callback + "export type Exposed = ReturnType<Parameters<typeof makeReader>[1]>;",
    "invalid-union-alias/src/client.ts":
      configured + "export type Exposed = ReturnType<typeof makeReader | typeof secret>;",
    "invalid-parameter-alias/src/client.ts":
      direct + "export type Exposed = Parameters<typeof makeReader>[1];",
    "invalid-private-alias/src/client.ts":
      direct + "type Hidden = Host; export type Exposed = Hidden;",
    "configured/src/client.ts": configured,
    "configured-direct/src/client.ts": configured.replace(
      "(opts) => build(router, opts)",
      "createClient"
    ),
    "invalid-factory-router/src/client.ts": configured.replace(
      "build(router, opts)",
      "build(preview, opts)"
    ),
    "invalid-factory-delegate/src/client.ts": configured.replace(
      "(opts) => build(router, opts)",
      "other"
    ),
    "invalid-factory-type/src/client.ts":
      inline + "export type Public = ReturnType<typeof readSecret>;",
    "invalid-extended-alias/src/client.ts":
      inline + 'export type Client = Omit<Wire, "a"> & { contract: Contract };',
    "invalid-pick/src/client.ts":
      inline + 'export type CreateClientOptions = Pick<Contract, "admin">;',
    "invalid-extended/src/client.ts":
      inline + 'export type Client = Omit<Wire, "a"> & { contract: typeof contract };',
    "invalid-input-parser/src/client.ts":
      inline +
      "function inputParser(schema: unknown) { return schema; } export const parseId = inputParser(IdSchema);",
    "invocation-inline/src/client.ts": actor(inline),
    "invocation-bound/src/client.ts": actor(source),
    "named/src/client.ts": named,
    "caller/src/client.ts":
      inline +
      `
      export type Client = RouterContractClient<Contract>;
      export type Caller = RouterClient<typeof router>;
      export type Ready = Context["deps"];
      export type Deps = Context["deps"];
      export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;
      function inputParser<T>(schema: T) { return (value) => (Value.Check(schema, value) ? value : undefined); }
      export const parseId = inputParser(IdSchema);
      export const parsePath = (value: unknown) => normalize(value);
      export function parseResult(value: unknown) { return decode(value); }
      export const MAX_SIZE = 512;
      export const MAX_BYTES: number = limit;
      export const INPUT_FLAG = flag satisfies string;
    `,
    "refined/src/client.ts":
      inline + 'export type Client = Omit<Wire, "a" | "b"> & Readonly<{a: A; b: B}>;',
    "invalid-alias/src/client.ts": inline + "export { contract as renamed };",
    "invalid-local/src/client.ts": inline + "const copy = contract; export { copy };",
    "invalid-barrel/src/client.ts": inline + 'export * from "./service/contract";',
    "invalid-namespace/src/client.ts": inline + 'export * as api from "./service/contract";',
    "invalid-default-function/src/client.ts":
      inline + "export default function parseId(value: unknown) { return decode(value); }",
    "validate-private-output/src/client.ts":
      inline +
      `
        export async function parseResult(value: unknown) {
          const schemas = contract.records.read["~orpc"].outputSchemas;
          const result = await schemas[0]["~standard"].validate(value);
          if (result.issues) throw new TypeError();
          return result.value;
        }
      `,
    "invalid-parser-alias/src/client.ts":
      inline + "const local = contract; export function parseResult() { return local; }",
    "invalid-parser-local/src/client.ts":
      inline + "export function parseResult() { const local = router; return local; }",
    "invalid-parser-procedure/src/client.ts":
      inline + "export function parseResult() { return contract.records.read; }",
    "invalid-parser-schemas/src/client.ts":
      inline +
      'export function parseResult() { return contract.records.read["~orpc"].inputSchemas; }',
    "invalid-parser-wrapped/src/client.ts":
      inline + "export function parseResult() { return { payload: contract.records }; }",
    "invalid-parser-arrow/src/client.ts":
      inline + "export const parseResult = () => wrap(contract.records);",
    "invalid-parser-object/src/client.ts":
      inline + "export function parseId(value: unknown) { return { contract }; }",
    "invalid-parser-create/src/client.ts": inline + "export const parseId = () => Type.Object({});",
    "invalid-default/src/client.ts": inline + "export default contract;",
    "invalid-type/src/client.ts":
      inline + 'export type { Contract as Shape } from "./service/contract";',
    "invalid-dto/src/client.ts":
      inline + 'export type { Record as Summary } from "./service/modules/a/model/dto/record";',
    "invalid-typealias/src/client.ts": inline + "export type Client = Contract;",
    "invalid-typeof/src/client.ts": inline + "export type Client = typeof contract;",
    "invalid-wrapper/src/client.ts": inline + "export const api = { contract };",
    "invalid-schema/src/client.ts": inline + "export const LIMIT = SettingsSchema;",
    "invalid-property/src/client.ts":
      inline +
      "export function parseId(value: unknown) { return decode(value); } parseId.schema = IdSchema;",
    "invalid-assign/src/client.ts":
      inline + "export const parseId = Object.assign(decode, { schema: IdSchema });",
    "invalid-alternate/src/client.ts":
      inline + 'export { SettingsSchema as settings } from "./shared";',
    "invalid-named-type/src/client.ts": inline + "export type Summary = PrivateResult;",
    "invalid-return/src/client.ts":
      inline + "export function parseId(value: unknown) { return IdSchema; }",
    "invalid-expando/src/client.ts":
      inline +
      "export function parseId(value: unknown) { return decode(value); } Object.assign(parseId, { schema: IdSchema });",
    "invalid-local-schema/src/client.ts": inline + "export const settings = Type.Object({});",
    "invalid-named/src/client.ts": named.replace("build(router, opts)", "build(preview, opts)"),
    "invalid-invocation/src/client.ts": actor(named).replace(
      "build(router, opts)",
      "build(preview, opts)"
    ),
    "bound/src/client.ts": source,
    "adjacent/src/client.ts": source.replace(
      "createRouterClient as build, call",
      "call, createRouterClient as build"
    ),
    "inline/src/client.ts": inline,
    "managed/src/client.ts": inline.replace(/export function createClient.*$/mu, ""),
    "invalid-direct/src/client.ts": source.replace("return make", "return other"),
    "invalid-sealed/src/client.ts": source.replace(
      "createNativeClient: make",
      "createNativeClient: other"
    ),
    "invalid-parser/src/client.ts": inline + "export const parseSettings = () => SettingsSchema;",
    "invalid-replay/src/client.ts": inline.replace("build(router, opts)", "build(preview, opts)"),
    "invalid-import/src/client.ts": source.replace(
      "createRouterClient as build, call",
      "call as build, createRouterClient"
    ),
    "invalid-aggregate/src/client.ts": `${source}\nexport { contract };`,
    "invalid-router/src/client.ts": `${source}\nconst exposed = router; export { exposed as api };`,
    "invalid-factory/src/client.ts": `${source}\nexport { make };`,
    "invalid-decoy/src/client.ts":
      source.replace("export const serviceRuntimeExport", "const unused") +
      "\nexport const serviceRuntimeExport = other;",
  };
  expect(await checkLaw(files, 8)).toEqual(
    Object.keys(files)
      .filter((file) => file.startsWith("invalid-"))
      .sort()
  );
}, 30_000);

async function checkLaw(
  files: Readonly<Record<string, string>>,
  version: 1 | 8 = 1
): Promise<string[]> {
  const ruleId = `service_v${version}_client_lineage`;
  const blueprint = ".habitat/blueprints/service";
  const rootPath = version === 1 ? blueprint : `${blueprint}/versions/${version}`;
  const patternPath = `${rootPath}/components/spine/client-lineage.md`;
  const root = await mkdtemp(path.join(tmpdir(), "service-client-lineage-"));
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
      `${JSON.stringify({ version: "0.0.2", patterns: [{ name: ruleId, level: "error", body: program }] })}\n`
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
    const report = parseReport(ruleId, stderr, stdout) as { results: readonly { path: string }[] };
    return [...new Set(report.results.map((result) => result.path))].sort();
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
