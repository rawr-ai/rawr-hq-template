import { expect, test } from "bun:test";
import "@orpc/effect/extensions/effect";
import type { WithEffectContext } from "@orpc/effect";
import { createRouterClient, os } from "@orpc/server";
import { Context, Effect } from "effect";
import { compileRuntimePlan } from "../../compiler/src/compile-runtime-plan";
import { defineServerApiPlugin } from "../../definition/src/index";
import type { RuntimeServerWebSocket } from "../../definition/src/plugin";
import { deriveServerFixture } from "../../derivation/test/helpers/server-source-fixture";
import { lowerWebSocket, type WebSocketCalls } from "../src/adapters/websocket";
import { createInvocationTracker } from "../src/invocation-tracker";
import { createNativeServerRequestAssembly, type NativeSocketContext } from "../src/server-request";
import { createServiceClientAssembly } from "../src/service-client-assembly";

const ambient = Context.Service<string>("test/socket/process-private");

function assembly(admission: ReturnType<typeof createInvocationTracker>) {
  const plugin = defineServerApiPlugin.factory()({
    capability: "socket",
    services: {},
    routeBase: "/api",
    api: () => ({}),
  })();
  const { plan } = compileRuntimePlan({ derivation: deriveServerFixture([plugin]) });
  return createNativeServerRequestAssembly({
    admission,
    identity: plan.identity,
    surface: plan.surfaces[0]!,
    runSocket: Effect.runPromiseExitWith(Context.make(ambient, "private")),
    capabilities: () => ({
      clients: {},
      resources: {
        has: () => false,
        get(): never {
          throw new Error("No resources selected.");
        },
      },
    }),
  });
}

async function connect(
  open: RuntimeServerWebSocket["open"],
  router: (
    rpc: ReturnType<typeof os.$context<NativeSocketContext>>
  ) => ReturnType<RuntimeServerWebSocket["router"]>,
  admission = createInvocationTracker()
) {
  const projection = lowerWebSocket(
    {
      path: "/live",
      admit: () => ({ caller: { id: "actor" } }),
      open,
      router,
    },
    assembly(admission)
  );
  const admitted = await projection.admit(
    new Request("http://local/live"),
    new AbortController().signal,
    1
  );
  if (admitted instanceof Response) throw new Error("Expected socket admission.");
  const sent: string[] = [];
  const peer: WebSocketCalls = admitted(
    { send: (data) => sent.push(String(data)) },
    () => void peer.close()
  );
  const call = (id: string) =>
    peer.message(JSON.stringify({ id, kind: "request", json: { url: "/read" } }));
  return { peer, sent, call, admission };
}

test("private admission evidence is consumed by each open exactly once", async () => {
  const admission = createInvocationTracker();
  const evidence = { caller: { id: "shared" }, handoff: "first-private" };
  const received: unknown[] = [];
  const calls: unknown[] = [];
  const projection = lowerWebSocket(
    {
      path: "/live",
      admit: () => evidence,
      open: ({ handoff, caller }) =>
        Effect.sync(() => {
          received.push({ handoff, caller });
          return received.length;
        }),
      router: (rpc) => ({
        read: rpc.handler(({ context }) => {
          if (!("connection" in context)) throw Error("Expected acquired connection");
          calls.push({
            caller: context.caller,
            connection: context.connection,
            hasEvidence: "handoff" in context,
          });
          return context.connection;
        }),
      }),
    },
    assembly(admission)
  );
  const admit = () =>
    projection.admit(new Request("http://local/live"), new AbortController().signal, 1);
  const first = await admit();
  evidence.handoff = "second-private";
  const second = await admit();
  evidence.handoff = "mutated";
  if (first instanceof Response || second instanceof Response) throw Error("Expected both peers");
  const sent: string[] = [];
  const socket = { send: (data: unknown) => sent.push(String(data)) };
  const a = first(socket, () => {});
  const b = second({ ...socket }, () => {});
  try {
    expect(() => first(socket, () => {})).toThrow(TypeError);
    await Promise.all([a.ready, b.ready]);
    expect(received).toEqual([
      { caller: evidence.caller, handoff: "first-private" },
      { caller: evidence.caller, handoff: "second-private" },
    ]);
    for (const peer of [a, b, a]) {
      await peer.message(
        JSON.stringify({
          id: "1",
          kind: "request",
          json: { url: "/read", body: { json: { handoff: "forged" } } },
        })
      );
    }
    expect(calls).toEqual(
      [1, 2, 1].map((connection) => ({ caller: evidence.caller, connection, hasEvidence: false }))
    );
    expect(sent).toHaveLength(3);
    expect(sent.join("")).not.toContain("private");
  } finally {
    await Promise.all([a.close(), b.close()]);
    await admission.closeAndDrain();
  }
});

test("malformed or unconsumed private evidence refuses admission", async () => {
  const admission = createInvocationTracker();
  const requests = assembly(admission);
  for (const handoff of [false, null, undefined, 1, {}, "no-open"]) {
    const projection = lowerWebSocket(
      {
        path: "/live",
        admit: () => ({
          caller: {},
          get handoff() {
            // Reading a single-use value must not disguise malformed evidence as absent.
            Reflect.deleteProperty(this, "handoff");
            return handoff as string;
          },
        }),
        ...(handoff === "no-open" ? {} : { open: () => Effect.succeed({}) }),
        router: () => ({}),
      },
      requests
    );
    const result = await projection.admit(
      new Request("http://local/live"),
      new AbortController().signal,
      1
    );
    expect(result).toBeInstanceOf(Response);
    if (result instanceof Response) expect(result.status).toBe(403);
  }
  await admission.closeAndDrain();
});

test("a plain socket starts immediately and has no connection value", async () => {
  const { peer, call, sent, admission } = await connect(undefined, (rpc) => ({
    read: rpc.handler(({ context }) => ("connection" in context ? "unexpected" : "plain")),
  }));
  expect(peer.ready).toBeUndefined();
  await call("plain");
  expect(sent[0]).toContain('"json":"plain"');
  await peer.close();
  await admission.closeAndDrain();
});

test("opening calls share the ordinary cap and cancellation frees a slot before acquisition", async () => {
  const acquire = Promise.withResolvers<void>();
  const observed: unknown[] = [];
  const value = { id: "live" };
  const { peer, sent, call, admission } = await connect(
    () =>
      Effect.promise(async () => {
        await acquire.promise;
        return value;
      }),
    (rpc) => ({
      read: rpc.handler(({ context }) => {
        observed.push(context.connection);
        return "ok";
      }),
    })
  );
  const first = call("cancelled");
  try {
    await call("busy");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("TOO_MANY_REQUESTS");
    expect(observed).toEqual([]);
    await peer.message(JSON.stringify({ id: "cancelled", kind: "cancel" }));
    await first;
    const next = call("accepted");
    await call("still-busy");
    expect(sent[1]).toContain("TOO_MANY_REQUESTS");
    acquire.resolve();
    await next;
    expect(observed).toHaveLength(1);
    expect(observed[0]).toBe(value);
    expect(sent[2]).toContain("accepted");
  } finally {
    acquire.resolve();
    await peer.close();
    await admission.closeAndDrain();
  }
});

test("closing during uninterruptible acquisition never activates and joins late release once", async () => {
  const started = Promise.withResolvers<void>();
  const acquire = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const events: string[] = [];
  const { peer, call, admission, sent } = await connect(
    ({ signal }) =>
      Effect.acquireRelease(
        Effect.promise(() => {
          started.resolve();
          signal.addEventListener("abort", () => events.push("aborted"));
          return acquire.promise;
        }),
        () =>
          Effect.promise(async () => {
            events.push("release");
            releasing.resolve();
            await finish.promise;
          })
      ),
    (rpc) => ({ read: rpc.handler(() => events.push("called")) })
  );
  const ready = peer.ready!.then(
    () => events.push("ready"),
    () => undefined
  );
  await started.promise;
  const request = call("early");
  const stopping = admission.closeAndDrain().then(() => events.push("disposed"));
  const closing = peer.close();
  expect(peer.close()).toBe(closing);
  const closed = closing.then(() => events.push("closed"));
  try {
    expect(events).toEqual(["aborted"]);
    await request;
    acquire.resolve();
    await releasing.promise;
    expect(events).toEqual(["aborted", "release"]);
    expect(sent).toEqual([]);
  } finally {
    acquire.resolve();
    finish.resolve();
    await Promise.all([ready, closed, stopping]);
  }
  expect(events.sort()).toEqual(["aborted", "closed", "disposed", "release"]);
});

test("a failed open refuses calls before its partial scope has finished unwinding", async () => {
  const finish = Promise.withResolvers<void>();
  const error = new Error("private setup failure");
  const events: string[] = [];
  const { peer, call, admission, sent } = await connect(
    () =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            await finish.promise;
            events.push("released");
          })
        );
        return yield* Effect.fail(error);
      }),
    (rpc) => ({ read: rpc.handler(() => events.push("called")) })
  );
  const early = call("early");
  try {
    await expect(peer.ready!).rejects.toBe(error);
    const close = peer.close();
    await early;
    expect(sent).toEqual([]);
    expect(events).toEqual([]);
    finish.resolve();
    await close;
    expect(events).toEqual(["released"]);
  } finally {
    finish.resolve();
    await peer.close();
    await admission.closeAndDrain();
  }
});

test("call descendants settle before scope release, while watcher descendants join after interruption", async () => {
  const admission = createInvocationTracker();
  const assembly = createServiceClientAssembly(admission);
  const entered = Promise.withResolvers<void>();
  const watcher = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const finishCall = Promise.withResolvers<void>();
  const finishWatcher = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const events: string[] = [];
  const route = os.$context<WithEffectContext<never>>();
  const service = {
    read: route.effect(function* () {
      entered.resolve();
      yield* Effect.onInterrupt(Effect.never, () =>
        Effect.promise(async () => {
          cleaning.resolve();
          await finishCall.promise;
          events.push("call released");
        })
      );
    }),
    watch: route.effect(function* () {
      watcher.resolve();
      yield* Effect.onInterrupt(Effect.never, () =>
        Effect.promise(async () => {
          await finishWatcher.promise;
          events.push("watch released");
        })
      );
    }),
    release: route.effect(function* () {
      events.push("connection released");
      releasing.resolve();
    }),
  };
  const bind = () =>
    assembly.bind({
      context: () => ({}),
      createNativeClient: (options) => createRouterClient(service, options),
    });
  const { peer, call, sent } = await connect(
    ({ signal }) =>
      Effect.gen(function* () {
        expect(Context.getOrUndefined(yield* Effect.context(), ambient)).toBeUndefined();
        signal.addEventListener("abort", () => events.push("aborted"));
        yield* Effect.addFinalizer(() => bind().release().pipe(Effect.orDie));
        yield* Effect.forkScoped(bind().watch());
        return "value";
      }),
    (rpc) => ({
      read: rpc.effect(function* ({ context }) {
        expect(context.connection).toBe("value");
        yield* bind().read();
      }),
    }),
    admission
  );
  await peer.ready;
  const request = call("blocked");
  await Promise.all([entered.promise, watcher.promise]);
  const stopping = admission.closeAndDrain().then(() => events.push("disposed"));
  const closing = peer.close().then(() => events.push("closed"));
  try {
    await cleaning.promise;
    expect(events).toEqual(["aborted"]);
    finishCall.resolve();
    await releasing.promise;
    expect(events).toEqual(["aborted", "call released", "connection released"]);
    expect(sent).toEqual([]);
  } finally {
    finishCall.resolve();
    finishWatcher.resolve();
    await Promise.all([request, closing, stopping]);
  }
  expect(events[3]).toBe("watch released");
  expect(events.slice(4).sort()).toEqual(["closed", "disposed"]);
});

test("self-withdrawal during open cannot revive the peer", async () => {
  const events: string[] = [];
  const { peer, admission } = await connect(
    ({ withdraw, signal }) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          withdraw({ code: 4001, reason: "Replaced" });
          events.push(signal.aborted ? "aborted" : "live");
        }),
        () => Effect.sync(() => events.push("released"))
      ),
    () => ({})
  );
  await expect(peer.ready!).rejects.toBeDefined();
  await peer.close();
  await admission.closeAndDrain();
  expect(events).toEqual(["aborted", "released"]);
});

test("one shared close reports a connection finalizer defect and still drains", async () => {
  const failure = new Error("failed release");
  const { peer, admission } = await connect(
    () => Effect.addFinalizer(() => Effect.die(failure)),
    () => ({})
  );
  await peer.ready;
  const drain = admission.closeAndDrain();
  const close = peer.close();
  await expect(close).rejects.toBe(failure);
  expect(peer.close()).toBe(close);
  await drain;
});
