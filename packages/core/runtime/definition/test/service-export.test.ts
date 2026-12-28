import { expect, expectTypeOf, test } from "bun:test";
import type { RouterContractClient } from "@orpc/contract";
import { createEffectClient, type EffectClient, type WithEffectContext } from "@orpc/effect";
import { createRouterClient, implement } from "@orpc/server";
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

test("keeps absent lanes and rejects copied handles or leaked producer fields", () => {
  const definition = defineService({ id: "no-lanes", deps: {} });
  const sameDefinition: ServiceOf<typeof definition> = definition;
  const contract = definition.oc.router({});
  const input = {
    extra: contract,
    contract,
    construct: () => ({
      kind: "service.client.construction-bound" as const,
      serviceId: definition.id,
      withInvocation: () => ({}),
    }),
  } as const;
  const service = sealService(definition, input);
  const selected: ServiceUse<typeof service> = useService(service);
  const erased: ServiceUse = selected;
  expect(sameDefinition).toBe(definition);
  expect(readServiceUse(erased).service === service).toBe(true);
  expect(Reflect.ownKeys(service).sort()).toEqual(["kind", "serviceId"]);
  const sealed = readServiceExport(service);
  expect(Object.isFrozen(sealed)).toBe(true);
  expect(sealed.definition).toBe(definition);
  expect(sealed.contract).toBe(contract);
  expect(sealed.construct).toBe(input.construct);
  expect(sealed).not.toHaveProperty("extra");
  expect(readServiceExport(serviceDep(service).service)).toBe(sealed);
  expect(readServiceExport(readServiceUse(selected).service)).toBe(sealed);
  expect(() => serviceDep({ ...service })).toThrow(TypeError);
  expect(() => useService({ ...service })).toThrow(TypeError);
  expect(() =>
    sealService(definition, { ...input, contract: undefined as unknown as typeof contract })
  ).toThrow(TypeError);
  const construct: Parameters<
    typeof sealService<typeof definition, typeof contract>
  >[1]["construct"] = input.construct;
  construct({ clients, deps: {} }).withInvocation({});
  if (false) {
    // @ts-expect-error Process-owned client assembly is required even without schema lanes.
    construct({ deps: {} });
    // @ts-expect-error No scope schema permits only absence, not an invented lane.
    construct({ clients, deps: {}, scope: "invented" });
    // @ts-expect-error No config schema permits only absence, not an invented lane.
    construct({ clients, deps: {}, config: 1 });
    // @ts-expect-error No invocation schema permits only absence, not an invented value.
    construct({ clients, deps: {} }).withInvocation({ invocation: "invented" });
  }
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
    const native = implement(contract).$context<{ trace: string } & WithEffectContext<never>>();
    const construct: Parameters<
      typeof sealService<typeof definition, typeof contract>
    >[1]["construct"] = ({ clients, deps, scope, config }) => {
      constructions += 1;
      const router = native.router({
        read: native.read.handler(({ input, context }) => {
          invocations += 1;
          return `${config.prefix}:${scope.tenant}:${deps.clock.now()}:${context.trace}:${input}`;
        }),
      });
      return {
        kind: "service.client.construction-bound",
        serviceId: definition.id,
        withInvocation: ({ invocation }) =>
          clients.bind({
            context: () => ({ trace: invocation.trace }),
            createNativeClient: (options) => createRouterClient(router, options),
          }),
      };
    };
    const service = sealService(definition, { contract, construct });
    if (false) {
      // @ts-expect-error A declaration alone is not a complete service dependency.
      serviceDep(definition);
      // @ts-expect-error A declaration and caller-paired contract cannot form a service use.
      useService(definition, { contract });
      const client = construct({
        clients,
        deps: { clock: { now: () => 7 } },
        scope: { tenant: "a" },
        config: { prefix: "b" },
      });
      construct({
        clients,
        // @ts-expect-error Ready resource dependencies retain their capability type.
        deps: { clock: {} },
        scope: { tenant: "a" },
        config: { prefix: "b" },
      });
      // @ts-expect-error Invocation schema output remains exact.
      client.withInvocation({ invocation: { trace: 1 } });
      sealService(definition, {
        contract,
        // @ts-expect-error A Promise is not a construction-bound managed client.
        construct: async () => client,
      });
      sealService(definition, {
        contract,
        construct: () => ({
          kind: "service.client.construction-bound",
          serviceId: "typed-service",
          // @ts-expect-error A Promise procedure is not an Effect-facing procedure.
          withInvocation: () => ({ read: async () => "x" }),
        }),
      });
      sealService(definition, {
        contract,
        construct: () => ({
          kind: "service.client.construction-bound",
          serviceId: "typed-service",
          // @ts-expect-error A wrong Effect success value does not implement the native output contract.
          withInvocation: () => ({ read: () => Effect.succeed(1) }),
        }),
      });
    }
    const parent = defineService({
      id: "parent",
      deps: { child: serviceDep(service) },
    });
    sealService(parent, {
      contract: {},
      construct: ({ deps }) => {
        deps.child.withInvocation({ invocation: { trace: "parent" } });
        return {
          kind: "service.client.construction-bound",
          serviceId: parent.id,
          withInvocation: () => ({}),
        };
      },
    });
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
    {
      contract: {},
      construct: () => ({
        kind: "service.client.construction-bound",
        serviceId: "parent",
        withInvocation: () => ({}),
      }),
    }
  );
  expect(() =>
    useService(parent, { binding: { dependencies: { child: { instance: "" } } } })
  ).toThrow(TypeError);
  const client = readServiceExport(service).construct({
    clients,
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
