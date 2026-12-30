import { type as schemaType } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { implement, os } from "@orpc/server";
import { Effect as NativeEffect } from "effect";
import { Type } from "typebox";
import { expect, test } from "vitest";
import { readServiceExport } from "../../runtime/definition/src/service";
import { createInvocationTracker } from "../../runtime/process-runtime/src/invocation-tracker";
import { createServiceClientAssembly } from "../../runtime/process-runtime/src/service-client-assembly";
import { RuntimeSchema } from "../../runtime/schema/src";
import * as effectFace from "../src/effect";
import { defineService, sealService } from "../src/service";

test("curated effects compose natively through a complete service without early execution", async () => {
  const calls = { construct: 0, body: 0, authored: 0 };
  const definition = defineService({ id: "native-composition", deps: {} });
  const contract = definition.oc.router({
    read: definition.oc.input(schemaType<string>()).output(schemaType<string>()),
  });
  const implementation = implement(contract).$context<WithEffectContext<never>>();
  const router = implementation.router({
    read: implementation.read.handler(({ input }) => {
      calls.body += 1;
      return `native:${input}`;
    }),
  });
  const service = sealService(definition, {
    view: router,
    project(ready) {
      calls.construct++;
      return ready;
    },
  });
  expect(calls).toEqual({ construct: 0, body: 0, authored: 0 });
  const client = readServiceExport(service)
    .construct(createServiceClientAssembly(createInvocationTracker()), {
      deps: {},
      scope: undefined,
      config: undefined,
    })
    .withInvocation({});
  const authored = effectFace.Effect.gen(function* () {
    calls.authored += 1;
    const input = yield* NativeEffect.succeed("input");
    return yield* client.read(input);
  });
  const native: NativeEffect.Effect<string, Error> = NativeEffect.map(authored, (value) =>
    value.toUpperCase()
  );
  const publicValue: effectFace.HabitatEffect<string, Error> = native;
  expect(NativeEffect.isEffect(authored)).toBe(true);
  expect(NativeEffect.isEffect(publicValue)).toBe(true);
  expect(calls).toEqual({ construct: 1, body: 0, authored: 0 });
  expect(await NativeEffect.runPromise(publicValue)).toBe("NATIVE:INPUT");
  expect(calls).toEqual({ construct: 1, body: 1, authored: 1 });
  expect(Object.keys(effectFace).sort()).toEqual(["Effect", "TaggedError"]);
  for (const name of [
    "runPromise",
    "runSync",
    "runFork",
    "Runtime",
    "ManagedRuntime",
    "Layer",
    "Scope",
  ]) {
    expect(name in effectFace).toBe(false);
    expect(name in effectFace.Effect).toBe(false);
  }
});

test("a restricted client captures a caller once and checks the live peer on every request", async () => {
  const writes: string[] = [];
  const peer = { allowed: true };
  const publish = (id: string) => {
    writes.push(id);
  };
  const caller = { actor: "owner", peer, publish };
  const definition = defineService({
    id: "documents",
    deps: {},
    invocation: RuntimeSchema.fromTypeBox(
      Type.Object({
        actor: Type.String(),
        peer: Type.Object({ allowed: Type.Boolean() }),
        publish: Type.Unsafe<typeof publish>({}),
      })
    ),
  });
  const errors = { FORBIDDEN: { data: schemaType<{ actor: string }>() } };
  const contract = definition.oc.router({
    docs: {
      save: definition.oc.input(schemaType<string>()).output(schemaType<string>()).errors(errors),
      count: definition.oc.output(schemaType<number>()),
    },
  });
  type Initial = WithEffectContext<never> & { invocation: typeof caller };
  const impl = implement(contract).$context<Initial>();
  const full = impl.router({
    docs: {
      save: impl.docs.save.handler(({ input, context }) => {
        expect(context.invocation.publish).toBe(publish);
        context.invocation.publish(input);
        return context.invocation.actor;
      }),
      count: impl.docs.count.handler(() => writes.length),
    },
  });
  let checks = 0;
  const gate = os
    .$context<Initial>()
    .errors(errors)
    .middleware(({ context, next, errors }) => {
      checks++;
      const { invocation } = context;
      expect(invocation.peer).toBe(peer);
      if (!invocation.peer.allowed) throw errors.FORBIDDEN({ data: { actor: invocation.actor } });
      return next();
    });
  const router = impl.use(gate).router(full);
  let captures = 0;
  const service = sealService(definition, {
    view: { docs: { save: router.docs.save } },
    captureInvocation(value) {
      captures++;
      return { ...value };
    },
  });
  const bound = readServiceExport(service).construct(
    createServiceClientAssembly(createInvocationTracker()),
    {
      deps: {},
      scope: undefined,
      config: undefined,
    }
  );
  const client = bound.withInvocation({ invocation: caller });
  caller.actor = "changed";
  expect(captures).toBe(1);
  expect(checks).toBe(0);
  expect(await NativeEffect.runPromise(client.docs.save("first"))).toBe("owner");
  peer.allowed = false;
  expect(await NativeEffect.runPromise(NativeEffect.flip(client.docs.save("next")))).toMatchObject({
    defined: true,
    code: "FORBIDDEN",
    data: { actor: "owner" },
  });
  const fresh = bound.withInvocation({ invocation: caller });
  expect(
    await NativeEffect.runPromise(NativeEffect.flip(fresh.docs.save("another")))
  ).toMatchObject({
    defined: true,
    code: "FORBIDDEN",
    data: { actor: "changed" },
  });
  expect(checks).toBe(3);
  expect(captures).toBe(2);
  expect(writes).toEqual(["first"]);
});
