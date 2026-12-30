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

  expect(findingPaths(findings)).toEqual([
    "invalid-client/src/client.ts",
    "invalid-incidental-client/src/client.ts",
  ]);
}, 30_000);

function fullClientCases() {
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
  return {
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
}

for (const version of [8, 9] as const) {
  test(`service@${version} follows the selected private factory on every exported client path`, async () => {
    const files = fullClientCases();
    expect(findingPaths(await checkLaw(files, version))).toEqual(invalidPaths(files));
  }, 30_000);
}

test("service@9 follows every private selection from root procedures to native calls", async () => {
  const seal = (name: string) => `
    export const ${name} = sealService(${name}Def, {
      contract: ${name}View,
      construct: ({ clients, deps }) => {
        const ready = bind(deps);
        return {
          kind: "service.client.construction-bound",
          serviceId: ${name}Def.id,
          withInvocation: ({ invocation }) => clients.bind({
            context: () => ready(invocation),
            createNativeClient: (options) => createRouterClient(${name}View, options),
          }),
        };
      },
    });
  `;
  const imports = `
    import { createRouterClient } from "@orpc/server";
    import { sealService } from "@habitat-ai/sdk/service";
    import type { Contract } from "./service/contract.js";
    import { router } from "./service/router.js";
  `;
  const direct = `
    export function createClient(options) { return createRouterClient(router, options); }
  `;
  const publication = seal("publication");
  const views = `
    const wakeView = { work: { wake: router.work.wake } };
    const publicationView = {
      work: { inspect: router.work.inspect, reconcile: router.work.reconcile },
    };
  `;
  const first = imports + views + seal("wake");
  const pair = first + publication;
  const swappedLeaf = "inspect: router.work.reconcile";
  const withDecoy = pair.replace(
    "const publicationView",
    `const unused = { work: { ${swappedLeaf}, reconcile: router.work.reconcile } };
    const publicationView`
  );
  const swapped = withDecoy.replace("router.work.inspect", "router.work.reconcile");
  const swapPath = "invalid-same-signature/src/client.ts";
  const full = seal("full")
    .replace("contract: fullView", "contract")
    .replace("createRouterClient(fullView,", "createRouterClient(router,");
  const mixed =
    pair.replace("import type { Contract }", "import { contract, type Contract }") + full;
  const files = {
    "direct/src/client.ts": imports + direct,
    "dual/src/client.ts": pair + direct,
    "two/src/client.ts": pair,
    "mixed/src/client.ts": mixed,
    // The product tests its intended grant independently of path identity.
    "added/src/client.ts": pair.replace("inspect:", "wake: router.work.wake, inspect:"),
    "invalid-module/src/client.ts": pair.replace("router.work.inspect", "router.other.inspect"),
    "unused-decoy/src/client.ts": withDecoy,
    [swapPath]: swapped,
    "invalid-leaf/src/client.ts": pair.replace("router.work.inspect", "other"),
    "invalid-wrapped-view/src/client.ts": pair.replace(
      "{ work: { wake: router.work.wake } }",
      "({ work: { wake: router.work.inspect } })"
    ),
    "invalid-whole-module/src/client.ts": pair.replace("{ wake: router.work.wake }", "router.work"),
    "invalid-empty/src/client.ts": pair.replace("{ wake: router.work.wake }", "{}"),
    "invalid-spread/src/client.ts": pair.replace("inspect:", "...other, inspect:"),
    "invalid-later-seal/src/client.ts": pair.replace(
      "contract: publicationView",
      "contract: wakeView"
    ),
    "invalid-widened/src/client.ts": pair.replace(
      "(publicationView, options)",
      "(router, options)"
    ),
    "invalid-shadow/src/client.ts":
      first +
      publication
        .replace("const ready = bind(deps);", "const publicationView = router;")
        .replace("ready(invocation)", "bind(deps)(invocation)"),
    "invalid-shadow-parameter/src/client.ts":
      first + publication.replace("clients, deps", "clients, deps, config: publicationView"),
    "invalid-override/src/client.ts": pair.replace(
      "contract: publicationView,",
      "contract: publicationView, ...other,"
    ),
    "invalid-root-override/src/client.ts": mixed.replace(
      full,
      full.replace("contract,", "contract, ...other,")
    ),
    "invalid-bind-override/src/client.ts": pair.replace(
      "(publicationView, options),",
      "(publicationView, options), ...other,"
    ),
    "invalid-public/src/client.ts": pair + "export { wakeView };",
    "invalid-parser/src/client.ts":
      pair + "export function parseWork() { return publicationView.work; }",
    "invalid-parser-alias/src/client.ts":
      pair + "const copy = wakeView; export const parseWork = () => wrap(copy);",
  };
  const findings = await checkLaw(files, 9);
  expect(findingPaths(findings)).toEqual(invalidPaths(files));

  // Identical pairs occur in both declarations. Only the sealed view should be marked.
  const offset = swapped.indexOf(swappedLeaf, swapped.indexOf("const publicationView"));
  expect(
    findings
      .filter((finding) => finding.path === swapPath)
      .map(({ start, end }) => [start.offset, end.offset])
  ).toEqual([[offset, offset + swappedLeaf.length]]);
}, 30_000);

for (const version of [10, 11] as const) {
  test(
    `service@${version} checks each managed view at the seal and preserves independent direct clients`,
    () => checkManagedViews(version),
    30_000
  );
}

async function checkManagedViews(version: 10 | 11) {
  const imports = `
    import { defineService, sealService } from "@habitat-ai/sdk/service";
    import { router } from "./service/router.js";
  `;
  const full =
    imports + "export const serviceRuntimeExport = sealService(definition, { view: router });";
  const first =
    imports +
    `
    export const worker = sealService(workerDef, {
      view: { work: { wake: router.work.wake } },
    });
  `;
  const view = "{ work: { inspect: router.work.inspect, reconcile: router.work.reconcile } }";
  const second = `export const publisher = sealService(publisherDef, { view: ${view} });`;
  const pair = first + second;
  const methods =
    first +
    second.replace(
      `view: ${view}`,
      `
    project({ deps }) { return { deps }; },
    view: ${view},
    captureInvocation(value) { return { ...value }; },
  `
    );
  const alternate = (selection: string) => first + second.replace(view, selection);
  const leaf = "inspect: router.work.reconcile";
  const wrongView = view.replace("inspect: router.work.inspect", leaf);
  const decoy = `const unused = ${wrongView};`;
  const swapped = first + decoy + second.replace(view, wrongView);
  const swapPath = "invalid-second-path/src/client.ts";
  const projectionPath = "invalid-alongside-projection/src/client.ts";
  const inProjection =
    first + second.replace(view, `${wrongView}, project: () => ({ deps: ${wrongView} })`);
  const direct = `
    import { createRouterClient as build } from "@orpc/server";
    export function createClient(options) { return build(router, options); }
  `;
  const bound =
    direct.replace("build(router, options)", "make(options)") +
    "const make = (build<typeof router, CallerContext>).bind(undefined, router);";
  const port =
    imports +
    `
    import type { Reader, Records } from "./service/model/ports/index.js";
    export type { Reader };
    export type { Records };
    export function makeReader(open: () => Reader, records: Records) {
      const definition = defineService({ id: "reader", deps: {} });
      return sealService(definition, {
        view: router,
        project: () => ({ deps: { reader: open(), records } }),
      });
    }
    export type Service = ReturnType<typeof makeReader>;
  `;
  const files = {
    "default/src/client.ts": full,
    "two/src/client.ts": pair,
    "methods/src/client.ts": methods,
    "invalid-method-view/src/client.ts": methods.replace(view, wrongView),
    "invalid-method-override/src/client.ts": methods.replace("project(", "construct("),
    "invalid-method-key/src/client.ts": methods.replace("project(", "[key]("),
    "invalid-accessor/src/client.ts": full.replace(
      "view:",
      "get project() { return adapt; }, view:"
    ),
    "decoy/src/client.ts": first + decoy + second,
    "added/src/client.ts": pair.replace("inspect:", "wake: router.work.wake, inspect:"),
    "captured/src/client.ts": pair.replace(
      "view:",
      "captureInvocation: value => ({ ...value }), view:"
    ),
    "projected/src/client.ts":
      first.replace("view:", "project, view:") +
      second.replace(view, `${view}, project: adapt, captureInvocation`),
    "ports/src/client.ts": port,
    "direct/src/client.ts": imports + direct,
    "bound/src/client.ts": imports + bound,
    "mixed/src/client.ts": pair + direct,
    "bound-mixed/src/client.ts": full + bound,
    [swapPath]: swapped,
    [projectionPath]: inProjection,
    "invalid-early/src/client.ts": pair.replace("router.work.inspect", "module.work.inspect"),
    "invalid-module/src/client.ts": pair.replace("router.work.inspect", "router.other.inspect"),
    "invalid-empty/src/client.ts": alternate("{}"),
    "invalid-empty-module/src/client.ts": alternate("{ work: {} }"),
    "invalid-subtree/src/client.ts": alternate("{ work: router.work }"),
    "invalid-spread/src/client.ts": alternate("{ work: { ...router.work } }"),
    "invalid-alias/src/client.ts": `const selected = ${view};` + alternate("selected"),
    "invalid-missing/src/client.ts": pair.replace(`view: ${view}`, "project"),
    "invalid-legacy/src/client.ts": pair.replace(`view: ${view}`, "contract, construct"),
    "invalid-construct/src/client.ts": pair.replace("view:", "construct: make, view:"),
    "invalid-contract/src/client.ts": full.replace("view:", "contract, view:"),
    "invalid-override/src/client.ts": full.replace("view: router", "view: router, ...extra"),
    "invalid-computed/src/client.ts": full.replace("view:", "[key]: other, view:"),
    "invalid-duplicate/src/client.ts": full.replace("view:", "view: other, view:"),
    "invalid-router/src/client.ts": pair + "export { router };",
    "invalid-router-origin/src/client.ts": pair.replace(
      "./service/router.js",
      "./service/modules/work/router.js"
    ),
    "invalid-seal-origin/src/client.ts": pair.replace("@habitat-ai/sdk/service", "./other"),
    "invalid-port/src/client.ts": port.replace("() => Reader", "() => Other"),
    "invalid-shadow/src/client.ts": port.replace("open: ()", "router: Other, open: ()"),
    "invalid-optional-shadow/src/client.ts": port.replace(
      "records: Records)",
      "records: Records, router?: Other)"
    ),
    "invalid-definition/src/client.ts": port.replace("sealService(definition", "sealService(other"),
    "invalid-direct/src/client.ts": pair + direct.replace("build(router", "build(other"),
    "invalid-bound/src/client.ts": full + bound.replace("undefined, router", "undefined, other"),
    "invalid-native/src/client.ts": full + direct.replace("@orpc/server", "./other"),
  };
  const findings = await checkLaw(files, version);
  expect(findingPaths(findings)).toEqual(invalidPaths(files));
  for (const [file, source] of [
    [swapPath, swapped],
    [projectionPath, inProjection],
  ] as const) {
    const offset = source.indexOf(leaf, source.indexOf("export const publisher"));
    expect(source.lastIndexOf(leaf)).toBeGreaterThan(source.indexOf(leaf));
    expect(
      findings
        .filter((finding) => finding.path === file)
        .map(({ start, end }) => [start.offset, end.offset])
    ).toEqual([[offset, offset + leaf.length]]);
  }
}

test("service@11 checks private dependencies and factory seals independently of exports", async () => {
  const imports = `import { defineService, sealService, serviceDep } from "@habitat-ai/sdk/service";
    import { router } from "./service/router.js";
  `;
  const direct = `
    import { createRouterClient } from "@orpc/server";
    export function createClient(options) { return createRouterClient(router, options); }
  `;
  const view = "{ work: { inspect: router.work.inspect } }";
  const leaf = "inspect: router.work.reconcile";
  const wrong = view.replace("inspect: router.work.inspect", leaf);
  const alias = `const alternate = ${wrong};`;
  const child = `sealService(definition, { view: ${view} })`;
  const parent = `
    const parent = defineService({ id: "parent", deps: { child: serviceDep(child) } });
    export const service = sealService(parent, { view: router });
  `;
  const definition = 'const definition = defineService({ id: "child", deps: {} });';
  const privateChild = imports + alias + definition + `const child = ${child};` + parent;
  const publicChild = privateChild.replace("const child =", "export const child =");
  const factory =
    imports +
    alias +
    `
    function makeChild() { ${definition} return ${child}; }
    const child = makeChild();
  ` +
    parent;
  const publicFactory = factory.replace("function makeChild", "export function makeChild");
  const nested =
    imports + alias + definition + parent.replace("serviceDep(child)", `serviceDep(${child})`);
  const swapped = privateChild.replace(view, wrong);
  const swapPath = "invalid-private-swap/src/client.ts";
  const aliasPath = "invalid-private/src/client.ts";
  const files = {
    "private/src/client.ts": privateChild,
    "private-full/src/client.ts": privateChild.replace(view, "router") + direct,
    "exported/src/client.ts": publicChild,
    "direct/src/client.ts": imports + direct,
    "factory/src/client.ts": factory,
    "public-factory/src/client.ts": publicFactory,
    "nested/src/client.ts": nested,
    [swapPath]: swapped,
    [aliasPath]: privateChild.replace(view, "alternate"),
    "invalid-exported/src/client.ts": publicChild.replace(view, "alternate"),
    "invalid-factory/src/client.ts": factory.replace(view, "alternate"),
    "invalid-public-factory/src/client.ts": publicFactory.replace(view, "alternate"),
    "invalid-nested/src/client.ts": nested.replace(view, "alternate"),
    "invalid-shadow/src/client.ts": factory
      .replace("makeChild()", "makeChild(router)")
      .replace("= makeChild()", "= makeChild(alternate)"),
    "invalid-local/src/client.ts": factory.replace(
      definition,
      `const router = alternate; ${definition}`
    ),
    "invalid-arrow/src/client.ts": privateChild.replace(
      `const child = ${child};`,
      `const makeChild = router => ${child}; const child = makeChild(alternate);`
    ),
    "unrelated/src/client.ts":
      factory + "function unused() { const router = alternate; return router; }",
    "invalid-subtree/src/client.ts": privateChild.replace(view, "{ work: router.work }"),
    "invalid-constructor/src/client.ts": privateChild.replace("view:", "construct, view:"),
    "invalid-namespace/src/client.ts":
      'import * as sdk from "@habitat-ai/sdk/service";' +
      privateChild.replace("const child = sealService", "const child = sdk.sealService"),
    "invalid-callee/src/client.ts": privateChild.replace(
      "const child = sealService",
      "const pick = sealService; const child = pick"
    ),
    "invalid-import/src/client.ts": privateChild
      .replace("sealService, serviceDep", "sealService, sealService as pick, serviceDep")
      .replace("const child = sealService", "const child = pick"),
  };
  const findings = await checkLaw(files, 11);
  expect(findingPaths(findings)).toEqual(invalidPaths(files));
  const offset = swapped.lastIndexOf(leaf);
  expect(offset).toBeGreaterThan(swapped.indexOf(leaf));
  const spans = (file: string) =>
    findings
      .filter((finding) => finding.path === file)
      .map(({ start, end }) => [start.offset, end.offset]);
  expect(spans(swapPath)).toEqual([[offset, offset + leaf.length]]);
  expect(spans(aliasPath)).toEqual([[0, files[aliasPath].length]]);
}, 30_000);

test("service@11 distinguishes a shadowing binding from an input field in a factory", async () => {
  const make = (parameter: string, body = "") => `
    import { defineService, sealService, serviceDep } from "@habitat-ai/sdk/service";
    import { router } from "./service/router.js";
    const alternate = { work: { inspect: router.work.reconcile } };
    const options = { router: alternate, source: alternate };
    type Options = typeof options;
    function makeChild(${parameter}) {
      const definition = defineService({ id: "child", deps: {} });
      ${body}
      return sealService(definition, { view: { work: { inspect: router.work.inspect } } });
    }
    const child = makeChild(options);
    const parent = defineService({ id: "parent", deps: { child: serviceDep(child) } });
    export const service = sealService(parent, { view: router });
  `;
  const local = (statement: string) => make("input: Options", statement);
  const nested = (fields: string) =>
    make(`{ child: { ${fields} } = options }: { child?: Options }`).replace(
      "makeChild(options);",
      "makeChild({ child: options });"
    );
  const ordinary = local("const { router: host } = input;");
  const files = {
    "field/src/client.ts": make("{ router: host }: Options"),
    "local/src/client.ts": ordinary,
    "other-block/src/client.ts": local("{ const { router } = input; observe(router); }"),
    "default-read/src/client.ts": make("{ source = router }: Options"),
    "nested-default-read/src/client.ts": nested("source: host = router"),
    "types/src/client.ts": 'import type * as sdk from "@habitat-ai/sdk/service";' + ordinary,
    "host-port/src/client.ts": `
      import { defineService, sealService } from "@habitat-ai/sdk/service";
      import { router } from "./service/router.js";
      import type { Host } from "./service/model/ports/index.js";
      export type { Host };
      export function makeReader({ read }: Host) {
        const definition = defineService({ id: "reader", deps: {} });
        return sealService(definition, { view: router, project: () => ({ deps: { read } }) });
      }
    `,
    "invalid-parameter/src/client.ts": make("{ router }: Options"),
    "invalid-exported/src/client.ts": make("{ router }: Options").replace(
      "function makeChild",
      "export function makeChild"
    ),
    "invalid-alias/src/client.ts": make("{ source: router }: Options"),
    "invalid-default/src/client.ts": make("{ router = options.router }: Options"),
    "invalid-default-alias/src/client.ts": make("{ source: router = options.router }: Options"),
    "invalid-nested-default/src/client.ts": nested("source: router"),
    "invalid-rest/src/client.ts": local("const { ...router } = input.source;"),
    "invalid-array/src/client.ts": local("const [router] = [input.source];"),
    "invalid-local/src/client.ts": local("const { router } = input;"),
    "invalid-local-alias/src/client.ts": local("let { source: router } = input;"),
    "invalid-block/src/client.ts": local("const { router } = input;").replace(
      "const { router } = input;",
      "if (input) { const { router } = input; return sealService(definition, { view: router }); }"
    ),
    "invalid-namespace/src/client.ts":
      'import * as sdk from "@habitat-ai/sdk/service";' +
      ordinary.replace("return sealService(", "const { sealService: pick } = sdk; return pick("),
  };
  expect(findingPaths(await checkLaw(files, 11))).toEqual(invalidPaths(files));
}, 30_000);

test("service@11 permits decoded values and rejects parser returns that expose private handles", async () => {
  const parser = `
    import { createRouterClient } from "@orpc/server";
    import { router } from "./service/router.js";
    import { contract as api } from "./service/contract.js";
    export function createClient(options) { return createRouterClient(router, options); }
    export async function parseResult(value: unknown) {
      const endpoint = api.work.inspect;
      const result = await endpoint["~orpc"].outputSchemas[0]["~standard"].validate(value);
      if (result.issues) throw new TypeError();
      return result.value;
    }
  `;
  const files = {
    "parsed/src/client.ts": parser,
    "field/src/client.ts": parser.replace("return result.value", "return { router: result.value }"),
    "invalid-root/src/client.ts": parser.replace("return result.value", "return api"),
    "invalid-renamed-router/src/client.ts": parser
      .replace("import { router }", "import { router, router as alternate }")
      .replace("return result.value", "return alternate"),
    "invalid-leaf/src/client.ts": parser.replace("return result.value", "return endpoint"),
    "invalid-router/src/client.ts": parser
      .replace("api.work", "router.work")
      .replace("return result.value", "return endpoint"),
  };
  expect(findingPaths(await checkLaw(files, 11))).toEqual(invalidPaths(files));
}, 30_000);

type GritFinding = {
  path: string;
  start: { offset: number };
  end: { offset: number };
};

function findingPaths(findings: readonly GritFinding[]) {
  return [...new Set(findings.map((finding) => finding.path))].sort();
}

function invalidPaths(files: Readonly<Record<string, string>>) {
  return Object.keys(files)
    .filter((file) => file.startsWith("invalid-"))
    .sort();
}

async function checkLaw(
  files: Readonly<Record<string, string>>,
  version: 1 | 8 | 9 | 10 | 11 = 1
): Promise<readonly GritFinding[]> {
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
    const report = parseReport(ruleId, stderr, stdout) as { results: readonly GritFinding[] };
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
