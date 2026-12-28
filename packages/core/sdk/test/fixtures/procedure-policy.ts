import assert from "node:assert/strict";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import "@habitat-ai/sdk/plugins/server/effect";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, sealService, serviceDep } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import { ORPCError } from "@orpc/client";
import type { WithEffectContext } from "@orpc/effect";
import { createRouterClient, implement, os } from "@orpc/server";
import { Context, Effect, Exit, Fiber, Queue } from "effect";
import { Type } from "typebox";

const log: string[] = [];
const writes: string[] = [];
const owners = new Map([
  ["a", "ada"],
  ["b", "ben"],
]);
const held = Promise.withResolvers<void>();
const resume = Promise.withResolvers<void>();
const running = Promise.withResolvers<void>();
const abort = new AbortController();
const reason = new Error("caller cancelled");
let finalized = 0,
  unsubscribed = 0,
  constructed = 0;
const def = defineService({
  id: "policy.documents",
  deps: {},
  invocation: RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() })),
});
const schema = standard(Type.Object({ id: Type.String({ minLength: 1 }) }));
const measured: typeof schema = {
  "~standard": {
    ...schema["~standard"],
    validate(value) {
      log.push("validate");
      return schema["~standard"].validate(value);
    },
  },
};
const checked = def.oc.input(measured).output(standard(Type.String()));
const denial = { FORBIDDEN: { data: standard(Type.Object({ id: Type.String() })) } };
const contract = def.oc.router({
  docs: {
    read: checked.errors(denial),
    save: checked.errors(denial),
    public: checked,
    undeclared: checked,
  },
});
function deny(id: string): never {
  throw new ORPCError("FORBIDDEN", { data: { id } });
}
// A fresh native policy has no parent middleware to replay.
const requireOwner = os
  .$context<{ actor: string }>()
  .middleware(({ context, next }, input: { id: string }) => {
    log.push("policy:" + context.actor);
    if (owners.get(input.id) !== context.actor) deny(input.id);
    return next({ context: { owner: context.actor } });
  });
type Initial = WithEffectContext<never> & { invocation: { actor: string } };
const impl = implement(contract).$context<Initial>();
const service = impl.use(({ context, next }) => {
  log.push("root");
  assert(Context.isContext(context["effect/context"]));
  const original = context["effect/wrap"];
  assert(original);
  const count: NonNullable<Initial["effect/wrap"]> = (program, opts) => {
    log.push("wrap:" + opts.kind);
    return original(program, opts);
  };
  return next({ context: { "effect/wrap": count } });
});
const module = service.docs.use(({ context, next }) => {
  log.push("module");
  return next({ context: { actor: context.invocation.actor } });
});
const read = module.read.use(requireOwner).handler(({ context, input }) => {
  log.push("read:" + context.owner);
  return context.owner + ":" + input.id;
});
const save = module.save.use(requireOwner).effect(function* ({ context, input, signal }) {
  log.push("save:" + context.owner);
  assert.equal(context.actor, context.owner);
  if (input.id === "cancel") {
    running.resolve();
    return yield* Effect.never.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          finalized++;
          assert.equal(signal?.reason, reason);
        })
      )
    );
  }
  if (input.id === "held") {
    held.resolve();
    yield* Effect.promise(() => resume.promise);
  }
  // Mutable authority must still hold at the write.
  if (owners.get(input.id) !== context.owner) deny(input.id);
  const value = context.owner + ":" + input.id;
  writes.push(value);
  return value;
});
const sibling = module.public.handler(({ context }) => {
  log.push("public:" + context.actor);
  return context.actor;
});
// The native types accept the same middleware on a procedure lacking the denial.
const undeclared = module.undeclared.use(requireOwner).handler(() => {
  throw new Error("denied call reached its handler");
});
const router = impl.router({ docs: { read, save, public: sibling, undeclared } });
const documents = sealService(def, {
  contract,
  construct: ({ clients }) => {
    constructed++;
    return {
      kind: "service.client.construction-bound",
      serviceId: def.id,
      withInvocation: ({ invocation }) =>
        clients.bind({
          context: () => ({ invocation }),
          createNativeClient: (options) => createRouterClient(router, options),
        }),
    };
  },
});

// A second service owns a narrower operation. Its only link to documents is the caller.
const previews = defineService({
  id: "policy.previews",
  deps: { source: serviceDep(documents) },
  invocation: RuntimeSchema.fromTypeBox(Type.Object({ user: Type.String() })),
});
const previewContract = previews.oc.router({
  preview: previews.oc
    .input(standard(Type.String()))
    .output(standard(Type.Union([Type.String(), Type.Null()]))),
});
const previewService = sealService(previews, {
  contract: previewContract,
  construct: ({ clients, deps }) => {
    const native = implement(previewContract).$context<
      WithEffectContext<never> & { user: string }
    >();
    const router = native.router({
      preview: native.preview.effect(function* ({ input, context }) {
        const source = deps.source.withInvocation({ invocation: { actor: context.user } });
        return yield* source.docs.read({ id: input }).pipe(
          Effect.catchIf(
            (error) => error instanceof ORPCError && error.defined && error.code === "FORBIDDEN",
            () => Effect.succeed(null)
          )
        );
      }),
    });
    return {
      kind: "service.client.construction-bound",
      serviceId: previews.id,
      withInvocation: ({ invocation }) =>
        clients.bind({
          context: () => invocation,
          createNativeClient: (options) => createRouterClient(router, options),
        }),
    };
  },
});

const done = Promise.withResolvers<void>();
const prefix = ["root", "module", "validate"];
function trace(tag: string, ...expected: string[]) {
  assert.deepEqual(log.splice(0), [...prefix, ...expected], tag);
}
function denied(error: unknown, defined: boolean, id: string) {
  assert(error instanceof ORPCError);
  assert.equal(error.code, "FORBIDDEN");
  assert.equal(error.defined, defined);
  assert.deepEqual(error.data, { id });
}
const plugin = defineServerLocalPlugin({
  capability: "exercise",
  instance: "probe",
  services: { documents: useService(documents), previews: useService(previewService) },
  subscribe: () =>
    Effect.acquireRelease(Queue.sliding<void>(1), (q) =>
      Queue.shutdown(q).pipe(
        Effect.andThen(
          Effect.sync(() => {
            unsubscribed++;
          })
        )
      )
    ),
  run: ({ clients }) =>
    Effect.gen(function* () {
      const client = (actor: string) =>
        clients.documents.withInvocation({ invocation: { actor } }).docs;
      const ada = client("ada"),
        ben = client("ben");
      const preview = (user: string) =>
        clients.previews.withInvocation({ invocation: { user } }).preview("a");
      assert.equal(yield* preview("ada"), "ada:a");
      trace("dependency-allowed", "policy:ada", "read:ada");
      assert.equal(yield* preview("ben"), null);
      trace("dependency-refused", "policy:ben");
      for (const key of ["read", "save"] as const) {
        const bad = yield* Effect.flip(ben[key]({ id: "" }));
        assert(bad instanceof ORPCError);
        assert.equal(bad.code, "BAD_REQUEST");
        trace("bad-" + key);
        denied(yield* Effect.flip(ben[key]({ id: "a" })), true, "a");
        trace("denied-" + key, "policy:ben");
        assert.deepEqual(writes, []);
      }
      denied(yield* Effect.flip(ben.undeclared({ id: "a" })), false, "a");
      trace("undeclared", "policy:ben");
      assert.equal(yield* ben.public({ id: "a" }), "ben");
      trace("sibling", "public:ben");
      assert.equal(yield* ada.read({ id: "a" }), "ada:a");
      trace("native", "policy:ada", "read:ada");
      owners.set("held", "ada");
      const pending = yield* Effect.forkChild(Effect.flip(ada.save({ id: "held" })));
      yield* Effect.promise(() => held.promise);
      trace("held", "policy:ada", "wrap:handler", "save:ada");
      denied(yield* Effect.flip(ben.save({ id: "held" })), true, "held");
      trace("overlap-denied", "policy:ben");
      assert.equal(yield* ben.save({ id: "b" }), "ben:b");
      trace("overlap-ok", "policy:ben", "wrap:handler", "save:ben");
      owners.set("held", "ben");
      resume.resolve();
      denied(yield* Fiber.join(pending), true, "held");
      assert.deepEqual(writes, ["ben:b"]);
      owners.set("cancel", "ada");
      const cancelling = yield* Effect.forkChild(
        Effect.flip(ada.save({ id: "cancel" }, { signal: abort.signal }))
      );
      yield* Effect.promise(() => running.promise);
      abort.abort(reason);
      const error = yield* Fiber.join(cancelling);
      assert.equal(error, reason);
      assert.equal(finalized, 1);
      trace("cancel", "policy:ada", "wrap:handler", "save:ada");
      assert.deepEqual(writes, ["ben:b"]);
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) {
            console.error(exit.cause);
            done.reject(exit.cause);
          } else done.resolve();
        })
      )
    ),
});
const app = defineApp({ id: "proof", plugins: [plugin] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "local" },
});
assert.equal(constructed, 0);
const started = await startApp(
  defineEntrypoint({
    id: "test",
    app,
    process: server,
    profile: defineRuntimeProfile({ id: "local", providers: [] }),
    identity: {
      app: app.id,
      process: server.id,
      entrypoint: "test",
      deployment: "fixture",
      source: "test",
    },
  }),
  {
    sources: { appRoot: process.cwd() },
    integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 500 },
  }
);
const timeout = setTimeout(() => done.reject(new Error("timed out: " + log)), 8000);
try {
  await done.promise;
} finally {
  clearTimeout(timeout);
  resume.resolve();
  abort.abort(reason);
  const stopping = started.stop();
  assert.equal(started.stop(), stopping);
  await stopping;
}
assert.equal(constructed, 1);
assert.equal(unsubscribed, 1);
console.log("procedure policy complete");
