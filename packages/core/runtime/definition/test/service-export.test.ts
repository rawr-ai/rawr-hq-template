import { expect, expectTypeOf, test } from "bun:test";
import type { RouterContractClient } from "@orpc/contract";
import { createEffectClient, type EffectClient, type WithEffectContext } from "@orpc/effect";
import { implement, os } from "@orpc/server";
import { Context, Effect } from "effect";
import { Type } from "typebox";
import { RuntimeSchema, standard } from "../../schema/src";
import {
  defineRuntimeResource,
  defineService,
  type InvocationBoundEffectServiceClient,
  readServiceExport,
  readServiceUse,
  resourceDep,
  type ServiceClientAssembly,
  type ServiceOf,
  type ServiceUse,
  sealService,
  serviceDep,
  useService,
} from "../src";

// Test-owned assembly, not a definition-owned runtime or production binder.
const clients: ServiceClientAssembly = {
  bind: ({ context, createNativeClient }) =>
    createEffectClient(
      createNativeClient({
        context: () => ({ ...context(), "effect/context": Context.empty() }),
      })
    ),
};

type TypesEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

test("delegates complete nested client and error typing to the official vendor contract", () => {
  const definition = defineService({ id: "vendor-types", deps: {} });
  const contract = definition.oc.router({
    nested: {
      read: definition.oc
        .input(standard(Type.Object({ id: Type.String() })))
        .output(standard(Type.String()))
        .errors({ MISSING: { data: standard(Type.Object({ id: Type.String() })) } }),
    },
  });
  const exact: TypesEqual<
    InvocationBoundEffectServiceClient<typeof contract>,
    EffectClient<RouterContractClient<typeof contract>>
  > = true;
  expect(exact).toBe(true);
  if (false) {
    // @ts-expect-error Assembly is one bounded capability, not a managed runtime.
    clients.runPromise(Effect.succeed(1));
    // @ts-expect-error Native process context is not exposed as a construction knob.
    clients.context;
  }
});

test("defaults absent lanes and rejects copied handles or leaked producer fields", async () => {
  const definition = defineService({ id: "no-lanes", deps: {} });
  const sameDefinition: ServiceOf<typeof definition> = definition;
  const deps = {};
  const view = {
    read: os
      .$context<{
        deps: object;
        scope: object;
        config: object;
        invocation: object;
        provided: object;
      }>()
      .handler(({ context }) => {
        expect(context.deps).toBe(deps);
        expect(context.scope).toEqual({});
        expect(context.config).toEqual({});
        expect(context.invocation).toEqual({});
        expect(context.provided).toEqual({});
        return "ok";
      }),
  };
  const service = sealService(definition, { view });
  const selected: ServiceUse<typeof service> = useService(service);
  const erased: ServiceUse = selected;
  expect(sameDefinition).toBe(definition);
  expect(readServiceUse(erased).service === service).toBe(true);
  expect(Reflect.ownKeys(service).sort()).toEqual(["kind", "serviceId"]);
  const sealed = readServiceExport(service);
  expect(Object.isFrozen(sealed)).toBe(true);
  expect(sealed.definition).toBe(definition);
  expect(sealed.contract).toBe(view);
  expect(service).not.toHaveProperty("view");
  expect(readServiceExport(serviceDep(service).service)).toBe(sealed);
  expect(readServiceExport(readServiceUse(selected).service)).toBe(sealed);
  expect(() => serviceDep({ ...service })).toThrow(TypeError);
  expect(() => useService({ ...service })).toThrow(TypeError);
  for (const legacy of [{ contract: view }, { construct: () => ({}) }]) {
    expect(() => sealService(definition, { view, ...legacy })).toThrow(TypeError);
  }
  const bound = sealed.construct(clients, { deps, scope: undefined, config: undefined });
  expect(await Effect.runPromise(bound.withInvocation({}).read())).toBe("ok");
  if (false) {
    // @ts-expect-error No invocation schema permits only absence.
    bound.withInvocation({ invocation: "invented" });
  }
});

test("preserves undefined from declared schemas and only defaults absent lanes", async () => {
  const schema = RuntimeSchema.fromTypeBox(Type.Undefined());
  expect(schema.validate(undefined)).toEqual({ success: true, value: undefined });
  const definition = defineService({
    id: "declared-undefined",
    deps: {},
    scope: schema,
    config: schema,
    invocation: schema,
  });
  const read = os
    .$context<{ scope: undefined; config: undefined; invocation: undefined }>()
    .handler(({ context }) => [context.scope, context.config, context.invocation]);
  const ready = { deps: {}, scope: undefined, config: undefined };
  const bound = readServiceExport(sealService(definition, { view: { read } })).construct(
    clients,
    ready
  );
  expect(await Effect.runPromise(bound.withInvocation({}).read())).toStrictEqual([
    undefined,
    undefined,
    undefined,
  ]);

  const mixed = defineService({ id: "mixed", deps: {}, invocation: schema });
  const inspect = os
    .$context<{ scope: object; config: object; invocation: undefined }>()
    .handler(({ context }) => [context.scope, context.config, context.invocation]);
  const client = readServiceExport(sealService(mixed, { view: { inspect } })).construct(
    clients,
    ready
  );
  expect(
    await Effect.runPromise(client.withInvocation({ invocation: undefined }).inspect())
  ).toStrictEqual([{}, {}, undefined]);
});

test("projects stable lanes once per binding and creates fresh provided context per execution", async () => {
  const definition = defineService({ id: "writer", deps: {} });
  const reads = { project: 0, deps: 0, scope: 0, config: 0 };
  const states: object[] = [];
  const provided: object[] = [];
  const view = {
    write: os
      .$context<{
        deps: { receipts: string[] };
        scope: undefined;
        config: undefined;
        invocation: object;
        provided: object;
      }>()
      .handler(({ context }) => {
        expect(context.scope).toBeUndefined();
        expect(context.config).toBeUndefined();
        expect(context.invocation).toEqual({});
        provided.push(context.provided);
        states.push(context.deps);
        return context.deps.receipts.push("written");
      }),
  };
  const service = sealService(definition, {
    view,
    project(ready) {
      expect(ready).not.toHaveProperty("clients");
      reads.project++;
      return {
        get deps() {
          reads.deps++;
          return { receipts: [] as string[] };
        },
        get scope() {
          reads.scope++;
          return undefined;
        },
        get config() {
          reads.config++;
          return undefined;
        },
      };
    },
  });
  const input = { deps: {}, scope: undefined, config: undefined };
  const { construct } = readServiceExport(service);
  const one = construct(clients, input);
  expect(reads).toEqual({ project: 1, deps: 1, scope: 1, config: 1 });
  const client = one.withInvocation({});
  expect(await Effect.runPromise(client.write())).toBe(1);
  expect(await Effect.runPromise(client.write())).toBe(2);
  expect(await Effect.runPromise(one.withInvocation({}).write())).toBe(3);
  expect(await Effect.runPromise(construct(clients, input).withInvocation({}).write())).toBe(1);
  expect(states[0]).toBe(states[1]);
  expect(states[0]).toBe(states[2]);
  expect(states[0]).not.toBe(states[3]);
  expect(new Set(provided).size).toBe(4);
  expect(reads).toEqual({ project: 2, deps: 2, scope: 2, config: 2 });
});

test("rejects asynchronous hooks at their own boundary", () => {
  const definition = defineService({
    id: "sync",
    deps: {},
    invocation: RuntimeSchema.fromTypeBox(Type.String()),
  });
  const input = { deps: {}, scope: undefined, config: undefined };
  const view = { read: os.handler(() => "ok") };
  const projecting = sealService(definition, {
    view,
    // @ts-expect-error A JavaScript producer may try to project asynchronously.
    project: async () => ({ deps: {} }),
  });
  expect(() => readServiceExport(projecting).construct(clients, input)).toThrow(TypeError);
  const capturing = sealService(definition, {
    view,
    // @ts-expect-error Capture cannot defer to a promise.
    captureInvocation: async () => "later",
  });
  expect(() =>
    readServiceExport(capturing).construct(clients, input).withInvocation({ invocation: "now" })
  ).toThrow(TypeError);
});

test("retains a complete typed native service after its producer scope leaves", async () => {
  let constructions = 0;
  let invocations = 0;
  const selected = (() => {
    const resource = defineRuntimeResource<"clock", { now(): number }>({
      id: "clock",
      title: "Clock",
      purpose: "Time",
    });
    const definition = defineService({
      id: "typed-service",
      deps: { clock: resourceDep(resource) },
      scope: RuntimeSchema.fromTypeBox(Type.Object({ tenant: Type.String() })),
      config: RuntimeSchema.fromTypeBox(Type.Object({ prefix: Type.String() })),
      invocation: RuntimeSchema.fromTypeBox(Type.Object({ trace: Type.String() })),
    });
    const contract = definition.oc.router({
      read: definition.oc.input(standard(Type.String())).output(standard(Type.String())),
    });
    const native = implement(contract).$context<
      WithEffectContext<never> & {
        invocation: { trace: string };
        deps: { clock: { now(): number } };
        config: { prefix: string };
        scope: { tenant: string };
      }
    >();
    const router = native.router({
      read: native.read.handler(({ input, context }) => {
        invocations += 1;
        const { config, scope, deps, invocation } = context;
        return [config.prefix, scope.tenant, deps.clock.now(), invocation.trace, input].join(":");
      }),
    });
    const service = sealService(definition, {
      view: router,
      project(ready) {
        constructions++;
        return ready;
      },
    });
    if (false) {
      // @ts-expect-error A declaration alone is not a complete service dependency.
      serviceDep(definition);
      // @ts-expect-error A declaration and caller-paired contract cannot form a service use.
      useService(definition, { contract });
    }
    return useService(service);
  })();
  expect(constructions).toBe(0);
  expect(invocations).toBe(0);
  const { service } = readServiceUse(selected);
  expect(readServiceUse(useService(service)).service).toBe(service);
  expect(Object.isFrozen(service)).toBe(true);
  expect(() => useService(service, { instance: "" })).toThrow(TypeError);
  const parent = sealService(
    defineService({ id: "parent", deps: { child: serviceDep(service) } }),
    { view: {} }
  );
  expect(() =>
    useService(parent, { binding: { dependencies: { child: { instance: "" } } } })
  ).toThrow(TypeError);
  const client = readServiceExport(service).construct(clients, {
    deps: { clock: { now: () => 7 } },
    scope: { tenant: "a" },
    config: { prefix: "b" },
  });
  expect(constructions).toBe(1);
  const first = client.withInvocation({ invocation: { trace: "one" } }).read("x");
  const second = client.withInvocation({ invocation: { trace: "two" } }).read("y");
  expect(invocations).toBe(0);
  expect(await Effect.runPromise(first)).toBe("b:a:7:one:x");
  expect(await Effect.runPromise(second)).toBe("b:a:7:two:y");
  expect(constructions).toBe(1);
  expect(invocations).toBe(2);
  type Read = ReturnType<typeof client.withInvocation>["read"];
  expectTypeOf<Parameters<Read>[0]>().toEqualTypeOf<string>();
  if (false) {
    // @ts-expect-error A numeric call cannot hide behind a string overload.
    const refused = client.withInvocation({ invocation: { trace: "a" } }).read(1);
    void refused;
  }
});
