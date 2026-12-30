import { type as schema } from "@orpc/contract";
import type { EffectClient } from "@orpc/effect";
import { os, type RouterClient } from "@orpc/server";
import { expectTypeOf } from "vitest";
import type { RuntimeSchema } from "../../runtime/schema/src";
import {
  defineService,
  type ServiceClients,
  type ServiceDefinition,
  sealService,
  useService,
} from "../src/service";

export function serviceSelectionTypes(
  invocation: RuntimeSchema<{ actor: string }>,
  weak: RuntimeSchema<object>
) {
  const definition = defineService({ id: "work", deps: {}, invocation });
  const inspect = os
    .$context<{ invocation: { actor: string } }>()
    .input(schema<string>())
    .errors({ MISSING: { data: schema<{ id: string }>() } })
    .handler(({ input }) => input);
  const write = os
    .$context<{ deps: { save: (id: string) => void } }>()
    .handler(({ context }) => context.deps.save("ready"));
  const router = { work: { inspect, write } };
  const reader = sealService(definition, { view: { work: { inspect: router.work.inspect } } });
  const uses = { reader: useService(reader) };
  type Read = ReturnType<ServiceClients<typeof uses>["reader"]["withInvocation"]>;
  expectTypeOf<Read>().toEqualTypeOf<
    EffectClient<RouterClient<{ work: { inspect: typeof inspect } }>>
  >();
  sealService(definition, {
    view: router,
    project(ready) {
      // @ts-expect-error Ready projections have no client assembly.
      ready.clients;
      // @ts-expect-error Invocation is supplied only at binding.
      ready.invocation;
      return { deps: { save: (_id: string) => {} } };
    },
    captureInvocation: ({ actor }) => ({ actor }),
  });
  // @ts-expect-error Selecting write requires projecting the missing port.
  sealService(definition, { view: router });
  // @ts-expect-error An incompatible projection cannot provide the port.
  sealService(definition, { view: router, project: () => ({ deps: { save: 42 } }) });
  // @ts-expect-error Legacy construction is not an option.
  sealService(definition, { view: { inspect }, construct: () => ({}) });
  // @ts-expect-error A separate contract cannot choose a second operation set.
  sealService(definition, { view: { inspect }, contract: router });
  // @ts-expect-error A cold contract has no implementation.
  sealService(definition, { view: { inspect: definition.oc } });
  // @ts-expect-error Capture must return the invocation type.
  sealService(definition, { view: { inspect }, captureInvocation: () => ({ actor: 0 }) });
  // @ts-expect-error The invocation lane cannot be supplied by projection.
  sealService(defineService({ id: "anonymous", deps: {} }), {
    view: { inspect },
    project: () => ({ deps: {}, invocation: { actor: "x" } }),
  });
  sealService(defineService({ id: "weak", deps: {}, invocation: weak }), {
    view: {},
    // @ts-expect-error A weak invocation type still rejects an asynchronous capture.
    captureInvocation: async (value) => value,
  });
  // @ts-expect-error A weak ready context still rejects an asynchronous projection.
  sealService(definition, { view: { inspect }, project: async () => ({}) });
}

export function serviceLaneTypes(
  schema: RuntimeSchema<undefined>,
  optional: { invocation?: RuntimeSchema<undefined> },
  options: { id: "a"; deps: {} } | { id: "b"; deps: {}; invocation: RuntimeSchema<undefined> }
) {
  const absent = defineService({ id: "absent", deps: {} });
  type Channels<D> =
    D extends ServiceDefinition<string, infer _Deps, infer S, infer C, infer I> ? [S, C, I] : never;
  expectTypeOf<Channels<typeof absent>>().toEqualTypeOf<[undefined, undefined, undefined]>();
  const declared = defineService({
    id: "declared",
    deps: {},
    scope: schema,
    config: schema,
    invocation: schema,
  });
  const scope = os.$context<{ scope: object }>().handler(() => 1);
  const config = os.$context<{ config: object }>().handler(() => 1);
  const invocation = os
    .$context<{ invocation: object }>()
    .handler(({ context }) => Object.keys(context.invocation));
  const read = os
    .$context<{ scope: undefined; config: undefined; invocation: undefined }>()
    .handler(() => 1);
  sealService(absent, { view: { scope, config, invocation } });
  // @ts-expect-error A misspelled schema must not silently become an absent lane.
  defineService({ id: "typo", deps: {}, invocaton: schema });
  sealService(declared, { view: { read }, captureInvocation: (value) => value });
  // @ts-expect-error Absent schemas supply empty records.
  sealService(absent, { view: { read } });
  // @ts-expect-error A declared undefined invocation is not an object.
  sealService(declared, { view: { invocation } });
  // @ts-expect-error A declared undefined scope is not an object.
  sealService(declared, { view: { scope } });
  // @ts-expect-error A declared undefined config is not an object.
  sealService(declared, { view: { config } });
  sealService(declared, {
    view: { scope, config },
    project: () => ({ scope: {}, config: {} }),
  });

  const maybe = defineService({ id: "maybe", deps: {}, ...optional });
  const either = os.$context<{ invocation: object | undefined }>().handler(() => 1);
  sealService(maybe, { view: { either } });
  // @ts-expect-error A conditionally present schema may validate undefined.
  sealService(maybe, { view: { invocation } });
  const union = defineService(options);
  sealService(union, { view: { either } });
  // @ts-expect-error The second definition supplies a schema even though the first omits it.
  sealService(union, { view: { invocation } });
}
