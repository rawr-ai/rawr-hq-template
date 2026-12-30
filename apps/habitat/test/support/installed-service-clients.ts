import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import path from "node:path";
import * as ts from "typescript";
import { expect } from "vitest";
import type { CommandResult, RunCommandOptions } from "./run-command.js";

// Keep the generated aggregate and module layout. Inspect is added to the private
// module and the direct client, but neither managed caller opted into it.
const moduleRoot = "service/modules/greeting";
const sources = {
  "service/base.ts": `
type Empty = Readonly<Record<PropertyKey, never>>;
export type Context = {
  readonly deps:
    | { dictionary: () => string; templates?: () => string }
    | { templates: () => string; dictionary?: () => string };
  readonly scope: Empty;
  readonly config: Empty;
  readonly invocation: { actor: string };
  readonly provided: Empty;
};
`,
  "service/impl.ts": `
import "@habitat-ai/sdk/plugins/server/effect";
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import { implement } from "@orpc/server";
import type { Context as ServiceContext } from "./base.js";
import { contract } from "./contract.js";

type Context = ServiceContext & { readonly "effect/context": EffectContext<never> };
export const impl = implement(contract).$context<Context>();
export const service = impl;
`,
  [moduleRoot + "/module.ts"]: `
import { service } from "../../impl.js";
export const module = service.greeting.use(({ context, next }) =>
  next({ context: { greeting: context.deps, actor: context.invocation.actor } })
);
`,
  [moduleRoot + "/contract/index.ts"]: `
import { greet, inspect, preview } from "./greet.js";
export const contract = { greet, preview, inspect };
`,
  [moduleRoot + "/contract/greet.ts"]: `
import { standard } from "@habitat-ai/sdk/service/schema";
import { oc } from "@orpc/contract";
import { Type } from "typebox";

export const greet = oc.input(standard(Type.String())).output(standard(Type.String())).errors({
  FORBIDDEN: { data: standard(Type.Object({ actor: Type.String({ description: "Refused caller." }) })) },
});
export const preview = oc.input(standard(Type.String())).output(standard(Type.String()));
export const inspect = oc.input(standard(Type.String())).output(standard(Type.String()));
`,
  [moduleRoot + "/router.ts"]: `
import { greet, inspect, preview } from "./router/greet.js";
export const router = { greet, preview, inspect };
`,
  [moduleRoot + "/router/greet.ts"]: `
import { events, entered } from "@fixture/greeting-resources/contract";
import { Effect } from "effect";
import { module } from "../module.js";

export const greet = module.greet.effect(function* ({ context, input, errors, signal }) {
  events.push({ handler: "greet", sibling: context.greeting.templates });
  if (!context.greeting.dictionary) throw new Error("missing dictionary");
  if (input === "deny") throw errors.FORBIDDEN({ data: { actor: context.actor } });
  if (input === "hold") {
    entered.resolve();
    return yield* Effect.never.pipe(Effect.ensuring(Effect.sync(() => { events.push(signal?.reason); })));
  }
  return [context.actor, input, context.greeting.dictionary()].join("/");
});
export const preview = module.preview.handler(({ context, input }) => {
  events.push({ handler: "preview", sibling: context.greeting.dictionary });
  if (!context.greeting.templates) throw new Error("missing templates");
  return [context.actor, input, context.greeting.templates()].join("/");
});
export const inspect = module.inspect.handler(() => {
  events.push("inspect");
  return "full only";
});
`,
};

const consumer = `
import type { ServiceClients, ServiceUse } from "@habitat-ai/sdk/service";
import type { AnyORPCError, ORPCError } from "@orpc/client";
import type { Effect } from "effect";
import * as api from "@fixture/greeting-service/client";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Check<T extends true> = T;
function check(clients: ServiceClients<{
  a: ServiceUse<typeof api.greeter>;
  b: ServiceUse<typeof api.previewer>;
}>) {
  const a = clients.a.withInvocation({ invocation: { actor: "A" } }).greeting;
  const b = clients.b.withInvocation({ invocation: { actor: "B" } }).greeting;
  type Greet = Check<Equal<keyof typeof a, "greet">>;
  type Preview = Check<Equal<keyof typeof b, "preview">>;
  const result = a.greet("hello", { signal: new AbortController().signal });
  type Channels<T> = T extends Effect.Effect<infer A, infer E, infer R> ? [A, E, R] : never;
  type Failure = Extract<Channels<typeof result>[1], { code: "FORBIDDEN" }>;
  type Actor = Check<Equal<Failure["data"], { actor: string }>>;
  type Output = Check<Equal<Channels<typeof result>, [string, Error | ORPCError<"FORBIDDEN", { actor: string }>, never]>>;
  type Other = Check<Equal<Channels<ReturnType<typeof b.preview>>, [string, Error, never]>>;
  type View = ReturnType<typeof clients.a.withInvocation>;
  type Calls = { [K in keyof View]: View[K][keyof View[K]] }[keyof View];
  type ServiceError = Effect.Error<ReturnType<Calls>>;
  type DeclaredError = Extract<ServiceError, AnyORPCError>;
  type Complete = Check<Equal<ServiceError, Error | Failure>>;
  type Declared = Check<Equal<DeclaredError, Failure>>;
  type PreviewOnly = Check<Equal<Extract<Effect.Error<ReturnType<typeof b.preview>>, AnyORPCError>, never>>;
  // @ts-expect-error A missing declaration dependency can silently erase this check.
  const invalid: Failure["data"] = { actor: 42 };
  // @ts-expect-error The input is still a string.
  a.greet(1);
  // @ts-expect-error Must supply an actor.
  clients.b.withInvocation({});
  // @ts-expect-error The aggregate stays private.
  type Private = api.Contract;
  // @ts-expect-error Internal modules have no package export.
  type Hidden = import("@fixture/greeting-service/dist/service/contract.js").Contract;
}
export function narrow(full: api.Client): Pick<api.Client["greeting"], "greet"> {
  return full.greeting;
}
`;

// Both providers use the same descriptors as the installed service. The event
// log records entry before a handler can fail because its dependency is absent.
async function writeResources(root: string, sdk: string) {
  await mkdir(root, { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "@fixture/greeting-resources",
      version: "0.0.0",
      type: "module",
      exports: { "./contract": "./contract.js" },
      dependencies: { "@habitat-ai/sdk": sdk },
    })
  );
  await writeFile(
    path.join(root, "contract.d.ts"),
    `
import type { RuntimeResource } from "@habitat-ai/sdk/runtime/resources";
export declare const dictionary: RuntimeResource<"dictionary", () => string>;
export declare const templates: RuntimeResource<"templates", () => string>;
export declare const events: unknown[];
export declare const entered: { resolve(): void };
`
  );
  await writeFile(
    path.join(root, "contract.js"),
    `
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";
export const dictionary = defineRuntimeResource({ id: "dictionary", title: "Words", purpose: "Greet" });
export const templates = defineRuntimeResource({ id: "templates", title: "Templates", purpose: "Preview" });
export const events = [];
export const entered = Promise.withResolvers();
`
  );
}

const probe = `
import assert from "node:assert/strict";
import { defineApp, defineProcessCatalog, defineEntrypoint, startApp } from "@habitat-ai/sdk/app";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineService, sealService } from "@habitat-ai/sdk/service";
import { os } from "@orpc/server";
import { Cause, Effect, Exit, Fiber, Queue } from "effect";
import { dictionary, templates, events, entered } from "@fixture/greeting-resources/contract";
import * as api from "@fixture/greeting-service/client";
import { narrow } from "./check.mts";

assert.deepEqual(Object.keys(api), ["createClient", "greeter", "previewer"]);
assert.equal(api.greeter.serviceId, "greeting.greet");
assert.equal(api.previewer.serviceId, "greeting.preview");
const deps = { dictionary: () => "words", templates: () => "forms" };
const full = api.createClient({ deps, scope: {}, config: {} });
assert.equal(await full.greeting.greet("hi"), "direct/hi/words");
assert.equal(await full.greeting.preview("hi"), "direct/hi/forms");
assert.deepEqual(events, [
  { handler: "greet", sibling: deps.templates },
  { handler: "preview", sibling: deps.dictionary },
]);
assert.equal(await narrow(full).inspect("hi"), "full only");

// These grants describe the consumer's requirement independently of the service.
const grants = { greet: [api.greeter, dictionary], preview: [api.previewer, templates] };
function select(name) {
  const provides = grants[name][1];
  const provider = defineRuntimeProvider({
    id: provides.id + ".provider", title: name, provides, requires: [],
    build: () => providerFx.acquireRelease({
      acquire: Effect.sync(() => {
        events.push("acquire:" + provides.id);
        return () => provides.id;
      }),
      release: () => Effect.sync(() => { events.push("release:" + provides.id); }),
    }),
  });
  return providerSelection({ provider });
}

function* exercise(clients, names) {
  for (const name of names) {
    const alias = clients[name + "Again"];
    assert.equal(clients[name], alias);
    const a = clients[name].withInvocation({ invocation: { actor: "A" } }).greeting;
    const b = alias.withInvocation({ invocation: { actor: "B" } }).greeting;
    // Reach an allowed handler on this very client before and after probing omissions.
    assert.equal(yield* a[name]("before"), "A/before/" + grants[name][1].id);
    assert.deepEqual(events.at(-1), { handler: name, sibling: undefined });
    for (const other of ["greet", "preview", "inspect"]) {
      if (other === name) continue;
      const before = events.slice();
      // The native proxy can resolve a leaf even when "in" reports false.
      let escaped;
      try { escaped = a[other]("forbidden"); }
      catch (error) { assert(error instanceof TypeError); }
      if (escaped) yield* Effect.exit(escaped);
      assert.deepEqual(events, before, "unintended handler: " + other);
      assert.equal(a[other], undefined);
      assert.equal(b[other], undefined);
    }
    for (const [caller, actor] of [[b, "B"], [a, "A"]]) {
      assert.equal(yield* caller[name]("hi"), actor + "/hi/" + grants[name][1].id);
      assert.deepEqual(events.at(-1), { handler: name, sibling: undefined });
    }
    assert.throws(() => alias.withInvocation({ invocation: { actor: 0 } }), /invocation failed/);
    if (name !== "greet") continue;
    const error = yield* Effect.flip(a.greet("deny"));
    assert.equal(error.defined, true);
    assert.equal(error.code, "FORBIDDEN");
    assert.deepEqual(error.data, { actor: "A" });
    if (names[0] !== "greet" || names[1] !== "preview") continue;
    const peer = clients.preview.withInvocation({ invocation: { actor: "P" } }).greeting;
    const abort = new AbortController();
    const child = yield* Effect.forkChild(Effect.flip(a.greet("hold", { signal: abort.signal })));
    yield* Effect.promise(() => entered.promise);
    abort.abort(new Error("cancel"));
    assert.equal(yield* Fiber.join(child), abort.signal.reason);
    assert.deepEqual(events.filter(e => e === abort.signal.reason), [abort.signal.reason]);
    assert.equal(yield* b.greet("after"), "B/after/dictionary");
    assert.equal(yield* peer.preview("after"), "P/after/templates");
  }
}

async function start(names, conflict = false) {
  events.length = 0;
  const done = Promise.withResolvers();
  const services = {};
  for (const name of names) {
    services[name] = useService(grants[name][0]);
    services[name + "Again"] = useService(grants[name][0]);
  }
  if (conflict) {
    const duplicate = defineService({ id: api.greeter.serviceId, deps: {} });
    services.other = useService(sealService(duplicate, {
      view: { greet: os.handler(() => "duplicate") },
      project: () => assert.fail("conflict reached projection"),
    }));
  }
  const peer = defineServerLocalPlugin({
    capability: "greeting", instance: "peer", services,
    subscribe: () => Effect.acquireRelease(Queue.sliding(1), Queue.shutdown),
    run: ({ clients }) => Effect.gen(function* () {
      const exit = yield* Effect.exit(Effect.gen(() => exercise(clients, names)));
      done.resolve(exit);
    }),
  });
  const app = defineApp({ id: "greeting", plugins: [peer] });
  const { server } = defineProcessCatalog({ server: { id: "server", roles: ["server"], harness: "local" } });
  const profile = defineRuntimeProfile({ id: "peer", providers: names.map(select) });
  const entry = defineEntrypoint({
    id: "dev", app, process: server, profile,
    identity: { app: app.id, process: server.id, entrypoint: "dev", deployment: "peer", source: app.id },
  });
  const started = await startApp(entry, {
    sources: { appRoot: import.meta.dirname },
    integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
  });
  const phase = key => events.filter(e => String(e).startsWith(key + ":")).sort();
  const expected = key => names.map(name => key + ":" + grants[name][1].id).sort();
  try {
    assert(!conflict);
    const exit = await done.promise;
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    assert.deepEqual(phase("acquire"), expected("acquire"));
    assert.deepEqual(phase("release"), []);
  } finally {
    await started.stop();
  }
  assert.deepEqual(phase("release"), expected("release"));
}

for (const names of [["preview"], ["greet"], ["greet", "preview"], ["preview", "greet"]]) await start(names);
await assert.rejects(start(["greet"], true), /conflicting complete service export/);
assert.deepEqual(events, []);
`;

type Run = (
  command: string,
  args: readonly string[],
  options: RunCommandOptions
) => Promise<CommandResult>;

export async function assertPackedServiceClients(
  serviceRoot: string,
  acceptanceRoot: string,
  checkPolicy: () => Promise<void>,
  run: Run,
  selectedClient: string
) {
  const reader = await mkdtemp(path.join(acceptanceRoot, "service-reader-"));
  const modules = path.join(reader, "node_modules");
  const service = path.join(modules, "@fixture/greeting-service");
  const resources = path.join(modules, "@fixture/greeting-resources");
  const link = path.join(serviceRoot, "node_modules/@fixture/greeting-resources");
  const manifest = path.join(serviceRoot, "package.json");
  const entries = Object.entries({ ...sources, "client.ts": selectedClient }).map(
    ([file, source]) => [path.join(serviceRoot, "src", file), source] as const
  );
  const original = await Promise.all(
    [manifest, ...entries.map(([file]) => file)].map(
      async (file) => [file, await readFile(file, "utf8")] as const
    )
  );
  const pkg = JSON.parse(original[0][1]);
  const command = async (cwd: string, name: string, ...args: string[]) => {
    const result = await run(name, args, { cwd, timeoutMs: 60_000 });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  };

  // Reuse only the producer's declared, installed dependencies. No workspace
  // node_modules above the reader, no second SDK identity or registry install.
  for (const name of Object.keys(pkg.dependencies)) {
    const dependency = findPackageJSON(name, manifest);
    if (!dependency) throw new Error("Missing installed dependency " + name);
    const target = path.join(modules, name);
    await mkdir(path.dirname(target), { recursive: true });
    await symlink(await realpath(path.dirname(dependency)), target, "junction");
  }
  await writeResources(resources, pkg.dependencies["@habitat-ai/sdk"]);
  await mkdir(path.dirname(link), { recursive: true });
  await symlink(resources, link, "junction");
  try {
    await writeFile(
      manifest,
      JSON.stringify({
        ...pkg,
        version: "0.0.0",
        peerDependencies: { "@fixture/greeting-resources": "0.0.0" },
      })
    );
    for (const [file, source] of entries) await writeFile(file, source);
    await checkPolicy();
    await command(serviceRoot, "bun", "run", "build");
    await command(
      serviceRoot,
      "bun",
      "pm",
      "pack",
      "--ignore-scripts",
      "--quiet",
      "--destination",
      reader
    );
    await mkdir(service);
    await command(
      reader,
      "tar",
      "-xzf",
      "fixture-greeting-service-0.0.0.tgz",
      "--strip-components=1",
      "-C",
      service
    );
    await checkReader(reader, service);
    await writeFile(path.join(reader, "probe.mjs"), probe);
    await command(reader, "node", "--no-global-search-paths", "probe.mjs");

    // A wider selection can be well formed and still grant an unintended call.
    // Prove that the independent consumer catches it with unchanged declarations.
    const installed = path.join(service, "dist/client.js");
    const baseline = await readFile(installed, "utf8");
    const wider = baseline.replace(
      "preview: router.greeting.preview",
      "preview: router.greeting.preview, inspect: router.greeting.inspect"
    );
    expect(wider).not.toBe(baseline);
    await writeFile(installed, wider);
    const refused = await run("node", ["--no-global-search-paths", "probe.mjs"], { cwd: reader });
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("unintended handler: inspect");
  } finally {
    for (const [file, source] of original) await writeFile(file, source);
    await rm(link);
    await rm(path.join(serviceRoot, "dist"), { recursive: true, force: true });
    await rm(reader, { recursive: true, force: true });
  }
}

async function checkReader(reader: string, service: string) {
  const file = path.join(reader, "check.mts");
  await writeFile(file, consumer);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    strict: true,
    skipLibCheck: false,
    noEmit: true,
  };
  const program = ts.createProgram([file], options);
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
  ).toEqual([]);
  const entry = path.join(service, "dist/client.d.ts");
  expect(program.getSourceFile(entry)).toBeDefined();
  expect(
    program.getSourceFiles().filter((f) => f.fileName.startsWith(service) && !f.isDeclarationFile)
  ).toEqual([]);
  const manifest = JSON.parse(await readFile(path.join(service, "package.json"), "utf8"));
  expect(Object.keys(manifest.exports)).toEqual(["./client"]);
  const specifiers = ts
    .preProcessFile(await readFile(entry, "utf8"))
    .importedFiles.map((f) => f.fileName);
  expect(manifest.dependencies["@orpc/client"]).toBe(manifest.dependencies["@orpc/server"]);
  for (const name of new Set(specifiers)) {
    if (!name.startsWith(".")) {
      expect(
        Object.keys(manifest.dependencies).some((d) => name === d || name.startsWith(d + "/")),
        name
      ).toBe(true);
    }
    expect(ts.resolveModuleName(name, entry, options, ts.sys).resolvedModule, name).toBeDefined();
  }
  // A hoisted emit can name @orpc/client where another layout uses re-exports.
  // Removing the direct link must leave no fallback to an SDK transitive copy.
  const resolve = () => ts.resolveModuleName("@orpc/client", entry, options, ts.sys).resolvedModule;
  expect(resolve()).toBeDefined();
  const direct = path.join(reader, "node_modules/@orpc/client");
  const target = await realpath(direct);
  await rm(direct);
  expect(resolve()).toBeUndefined();
  await symlink(target, direct, "junction");
}
