/// <reference types="bun-types" />
// Run unchanged in a consumer with the built SDK, native oRPC, Effect, TypeBox and Elysia.
// Use --lib ES2022 --types bun-types,node here. The DOM WebSocket constructor rejects Bun's headers.
import assert from "node:assert/strict";
import "@habitat-ai/sdk/plugins/server/effect";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerApiPlugin, useService } from "@habitat-ai/sdk/plugins/server";
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import { type as schema } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { openapi } from "@orpc/openapi";
import { createRouterClient, implement, os, type RouterClient } from "@orpc/server";
import { Effect } from "effect";
import { Type } from "typebox";

const events: string[] = [];
const reading = Promise.withResolvers<void>();
const accepted = Promise.withResolvers<void>();
const finishingRead = Promise.withResolvers<void>();
const finishRead = Promise.withResolvers<void>();
const finishedRead = Promise.withResolvers<void>();
const finishingWrite = Promise.withResolvers<void>();
const finishWrite = Promise.withResolvers<void>();
const receipts = new Map<string, string>();
// The plugin keeps live controls here. The service only receives the verified actor.
const peers = new Map<number, () => void>();
const released: number[] = [];
let expired: number | undefined;
let opened = 0;
const store = defineRuntimeResource<"counter.store", typeof receipts>({
  id: "counter.store",
  title: "Receipts",
  purpose: "One counter per verified actor",
});
const provider = defineRuntimeProvider({
  id: "counter.memory",
  title: "In-memory counter",
  provides: store,
  requires: [],
  build: () =>
    providerFx.acquireRelease({
      acquire: Effect.sync(() => {
        events.push("acquire");
        return receipts;
      }),
      release: () =>
        Effect.sync(() => {
          assert.equal(peers.size, 0);
          assert.equal(released.length, opened);
          events.push("release");
        }),
    }),
});

const definition = defineService({
  id: "counter",
  deps: { store: resourceDep(store) },
  invocation: RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() })),
});
const contract = definition.oc.router({
  next: definition.oc.output(standard(Type.String())),
  act: definition.oc.input(standard(Type.String())).errors({ FORBIDDEN: {} }),
  lookup: definition.oc.output(standard(Type.Union([Type.String(), Type.Null()]))),
});
const counter = sealService(definition, {
  contract,
  construct: ({ clients, deps }) => {
    const base = implement(contract).$context<{ actor: string } & WithEffectContext<never>>();
    const router = base.router({
      next: base.next.effect(function* () {
        reading.resolve();
        return yield* Effect.never.pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              finishingRead.resolve();
              await finishRead.promise;
              events.push("read settled");
              finishedRead.resolve();
            })
          )
        );
      }),
      act: base.act.effect(function* ({ input, context: { actor }, errors }) {
        if (actor !== "writer") return yield* Effect.fail(errors.FORBIDDEN());
        deps.store.set(actor, input);
        events.push("accepted");
        accepted.resolve();
        // The service owns the receipt even when this caller never gets a reply.
        return yield* Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.promise(async () => {
              finishingWrite.resolve();
              await finishWrite.promise;
              assert.equal(deps.store.get(actor), input);
              events.push("write settled");
            })
          )
        );
      }),
      lookup: base.lookup.effect(function* ({ context: { actor } }) {
        return yield* Effect.succeed(deps.store.get(actor) ?? null);
      }),
    });
    return {
      kind: "service.client.construction-bound",
      serviceId: definition.id,
      withInvocation: ({ invocation }) =>
        clients.bind({
          context: () => ({ actor: invocation.actor }),
          createNativeClient: (options) => createRouterClient(router, options),
        }),
    };
  },
});

const writerKey = crypto.randomUUID();
const readerKey = crypto.randomUUID();
const grants = new Map<string, string>([
  [writerKey, "writer"],
  [readerKey, "reader"],
]);
const session = { grants: ["list"] };
const pending = Promise.withResolvers<void>();
const cancelled = Promise.withResolvers<void>();
const cancellingDenial = Promise.withResolvers<void>();
const finishDenial = Promise.withResolvers<void>();
const verify = Promise.withResolvers<void>();
const loading = Promise.withResolvers<void>();
const loaded = Promise.withResolvers<void>();
let loaders = 0;
let verified = 0;
let projections = 0;
let streamClosed = 0;
const plugin = defineServerApiPlugin.factory()({
  capability: "counter",
  services: { counter: useService(counter) },
  routeBase: "/api",
  api: () => ({
    name: os.meta(openapi({ method: "GET", path: "/name" })).handler(() => "counter"),
  }),
  webSocket: {
    path: "/live",
    async admit(request, signal) {
      const token = request.headers.get("authorization");
      const actor = token && grants.get(token);
      if (!actor) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("denied"));
          },
          async cancel() {
            cancellingDenial.resolve();
            await finishDenial.promise;
            events.push("refusal settled");
          },
        });
        return new Response(body, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      }
      if (request.headers.has("x-hold")) {
        pending.resolve();
        signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
        await verify.promise;
      }
      verified++;
      return { caller: { actor, session }, handoff: `source-for-${actor}` };
    },
    open({ caller, handoff, withdraw }) {
      assert.equal(handoff, `source-for-${caller.actor}`);
      return Effect.acquireRelease(
        Effect.sync(() => {
          const id = ++opened;
          peers.set(id, () => withdraw({ code: 4001, reason: "Replaced" }));
          return { id };
        }),
        ({ id }) =>
          Effect.sync(() => {
            assert(peers.delete(id));
            released.push(id);
          })
      );
    },
    canSend(connection) {
      return connection.id !== expired;
    },
    router(rpc) {
      projections++;
      return {
        delayed: rpc.lazy(async () => {
          loaders++;
          loading.resolve();
          await loaded.promise;
          return {
            default: {
              ping: rpc.input(schema<ReadableStream | undefined>()).handler(() => "ready"),
            },
          };
        }),
        challenge: rpc.handler(({ context }) => {
          assert(!("handoff" in context));
          assert(!("handoff" in context.caller));
          assert(Object.isFrozen(context.caller));
          assert(Object.isFrozen(context.caller.session.grants));
          return { ...context.caller, link: context.connection.id };
        }),
        next: rpc.effect(function* ({ context }) {
          return yield* context.clients.counter
            .withInvocation({ invocation: context.caller })
            .next();
        }),
        act: rpc
          .input(standard(Type.String()))
          .errors({ FORBIDDEN: {} })
          .effect(function* ({ input, context }) {
            return yield* context.clients.counter
              .withInvocation({ invocation: context.caller })
              .act(input);
          }),
        lookup: rpc.effect(function* ({ context }) {
          return yield* context.clients.counter
            .withInvocation({ invocation: context.caller })
            .lookup();
        }),
        unsupported: rpc.handler(
          () =>
            new ReadableStream({
              cancel() {
                streamClosed++;
              },
            })
        ),
      };
    },
  },
})();
type Client = RouterClient<ReturnType<typeof plugin.webSocket.router>>;

const hostname = "127.0.0.1";
const reservation = Bun.serve({ hostname, port: 0, fetch: () => new Response() });
const port = reservation.port!;
await reservation.stop(true);
const origin = `http://${hostname}:${port}`;
const address = `ws://${hostname}:${port}/live`;
const harness = createElysiaHarness({
  id: "public",
  hostname,
  port,
  publicDocument: { path: "/openapi.json", info: { title: "Counter", version: "1" } },
  webSocket: { origin, maxInFlight: 2 },
});
const app = defineApp({ id: "counter", plugins: [plugin] });
const processDef = defineProcessCatalog({ main: { id: "counter", roles: ["server"] } }).main;
const profile = defineRuntimeProfile({
  id: "local",
  providers: [providerSelection({ provider })],
  configSources: [],
  harnesses: [harness.id],
});
const entry = defineEntrypoint({
  id: "main",
  app,
  profile,
  process: processDef,
  identity: {
    app: app.id,
    process: processDef.id,
    entrypoint: "main",
    deployment: "synthetic",
    source: "fixture",
  },
});
const start = (listener = harness) =>
  startApp(entry, {
    sources: { appRoot: process.cwd() },
    integrations: [{ surface: "server/api", harness: listener }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 100 },
  });

function connect(authorization: string, browserOrigin = origin) {
  const ws = new WebSocket(address, {
    headers: { host: new URL(browserOrigin).host, origin: browserOrigin, authorization },
  });
  const closed = Promise.withResolvers<CloseEvent>();
  ws.addEventListener("close", (event) => closed.resolve(event), { once: true });
  const client: Client = createORPCClient(
    new RPCLink({
      connect: () => ws,
      reconnect: false,
      headers: { "x-actor": "writer" },
    })
  );
  return { client, closed: closed.promise };
}

const callbacks = process.listenerCount("beforeExit");
assert.equal(projections, 0);
const active = await start();
try {
  assert.equal((await active.health("readiness")).status, "passing");
  const document = (await (await fetch(origin + "/openapi.json", { keepalive: false })).json()) as {
    paths: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(document.paths), ["/api/name"]);
  const a = connect(writerKey);
  const b = connect(readerKey);
  const original = await a.client.challenge();
  assert.equal(original.actor, "writer");
  assert.equal((await b.client.challenge()).actor, "reader");
  const idle = connect(writerKey);
  const twin = await idle.client.challenge();
  assert.equal(twin.actor, original.actor);
  assert.notEqual(twin.link, original.link);
  const replace = peers.get(twin.link);
  assert(replace);
  replace();
  const closed = await idle.closed;
  assert.equal(closed.code, 4001);
  assert.equal(closed.reason, "Replaced");
  const replacement = connect(writerKey);
  const fresh = await replacement.client.challenge();
  assert.notEqual(fresh.link, twin.link);
  replace(); // A stale callback cannot close the replacement or its sibling.
  assert.deepEqual(await replacement.client.challenge(), fresh);
  assert.deepEqual(await a.client.challenge(), original);
  assert.equal(verified, 4);
  assert.equal(opened, 4);
  session.grants.push("new");
  assert.deepEqual((await a.client.challenge()).session.grants, ["list"]);
  assert.deepEqual((await b.client.challenge()).session.grants, ["list"]);
  assert.equal(projections, 1);
  await assert.rejects(b.client.act("denied"), { code: "FORBIDDEN" });
  await assert.rejects(a.client.unsupported(), { code: "INTERNAL_SERVER_ERROR" });
  assert.equal(streamClosed, 1);

  const discarded = Promise.withResolvers<void>();
  const stream = new ReadableStream({ cancel: () => discarded.resolve() });
  await assert.rejects(a.client.delayed.ping(stream), { code: "BAD_REQUEST" });
  await discarded.promise;
  assert.equal(loaders, 0);

  const cancel = new AbortController();
  const reason = new Error("Stop just this read");
  const read = assert.rejects(
    a.client.next(undefined, { signal: cancel.signal }),
    (error) => error === reason
  );
  await reading.promise;
  // Routing itself consumes a slot. A full connection must not start another loader.
  const first = a.client.delayed.ping(undefined);
  await loading.promise;
  await assert.rejects(a.client.delayed.ping(undefined), { code: "TOO_MANY_REQUESTS" });
  assert.equal(loaders, 1);
  loaded.resolve();
  assert.equal(await first, "ready");
  const lost = assert.rejects(a.client.act("receipt"), { name: "ConnectionClosedError" });
  await accepted.promise;
  await assert.rejects(a.client.lookup(), { code: "TOO_MANY_REQUESTS" });
  cancel.abort(reason);
  await read;
  await finishingRead.promise;
  await assert.rejects(a.client.lookup(), { code: "TOO_MANY_REQUESTS" });
  assert.equal(await b.client.lookup(), null);
  finishRead.resolve();
  await finishedRead.promise;
  assert.equal(await a.client.lookup(), "receipt");

  const late = new WebSocket(address, {
    headers: { origin, authorization: writerKey, "x-hold": "true" },
  });
  const refused = Promise.withResolvers<void>();
  late.addEventListener("open", () => {
    late.close();
    refused.reject(new Error("Late upgrade"));
  });
  late.addEventListener("close", () => refused.resolve());
  late.addEventListener("error", () => {});
  await pending.promise;

  const stop = active.stop();
  assert.equal(active.stop(), stop);
  await Promise.all([cancelled.promise, finishingWrite.promise, lost]);
  for (const peer of [a, b, replacement]) assert.equal((await peer.closed).code, 1001);
  verify.resolve();
  await refused.promise;
  await Bun.sleep(125);
  const draining = active.finalization();
  assert(draining.state === "draining" && draining.deadlineExceeded);
  assert(draining.pendingNativeStop.length > 0);
  assert.equal(active.stop(), stop);
  assert(peers.has(original.link)); // The accepted write is still cleaning up.
  assert.deepEqual(events, ["acquire", "accepted", "read settled"]);
  finishWrite.resolve();
  await stop;
  assert.equal(opened, 4); // The late upgrade never opened.
  assert.equal(released.filter((id) => id === twin.link).length, 1);
  assert.deepEqual(active.finalization(), { state: "settled", deadlineExceeded: true });
  assert.deepEqual(events, ["acquire", "accepted", "read settled", "write settled", "release"]);

  const browser = "https://counter.example:8443";
  const checking = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<true>();
  let httpChecks = 0;
  const restarted = await start(
    createElysiaHarness({
      id: harness.id,
      hostname,
      port,
      publicDocument: false,
      admitHttp(request, signal) {
        httpChecks++;
        if (!grants.has(request.headers.get("authorization") ?? ""))
          return new Response("denied", { status: 403 });
        if (request.headers.has("x-hold")) {
          checking.resolve();
          signal.addEventListener("abort", () => aborted.resolve(), { once: true });
          return allow.promise;
        }
        return true;
      },
      webSocket: {
        origin: browser,
        maxPayloadLength: 2048,
        maxReplyBytes: 4096,
      },
    })
  );
  try {
    const verifiedBeforeRestart = verified;
    const headers = { authorization: readerKey };
    assert.equal((await fetch(origin + "/api/name")).status, 403);
    assert.equal((await fetch(origin + "/openapi.json", { headers })).status, 404);
    assert.equal(await fetch(origin + "/api/name", { headers }).then((r) => r.json()), "counter");
    assert.equal(httpChecks, 3);
    const current = connect(writerKey, browser);
    const reverified = await current.client.challenge();
    assert.equal(verified, verifiedBeforeRestart + 1);
    assert.equal(opened, 5);
    assert.notEqual(reverified.link, original.link);
    assert.deepEqual(reverified.session.grants, ["list", "new"]);
    assert.equal(await current.client.lookup(), "receipt");

    // Delivery permission ends separately for two connections with identical claims.
    const other = connect(writerKey, browser);
    expired = (await other.client.challenge()).link;
    await assert.rejects(other.client.lookup(), { name: "ConnectionClosedError" });
    assert.equal((await other.closed).code, 1008);
    assert.equal(await current.client.lookup(), "receipt");
    assert.equal(events.filter((event) => event === "accepted").length, 1);

    // An unsuccessful upgrade still owns an HTTP body, even after the caller has gone.
    const abort = new AbortController();
    const denial = await fetch(origin + "/live", {
      keepalive: false,
      signal: abort.signal,
      headers: {
        origin: browser,
        host: new URL(browser).host,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    assert.equal(denial.status, 401);
    assert.equal(denial.headers.get("WWW-Authenticate"), "Bearer");
    assert.equal(new TextDecoder().decode((await denial.body!.getReader().read()).value), "denied");
    abort.abort();
    await cancellingDenial.promise;
    assert.equal(httpChecks, 3);
    const held = fetch(origin + "/api/name", { headers: { ...headers, "x-hold": "true" } });
    await checking.promise;
    const stopping = restarted.stop();
    await aborted.promise;
    assert.equal((await current.closed).code, 1001);
    await Bun.sleep(125);
    assert.equal(restarted.finalization().state, "draining");
    assert.deepEqual(events.slice(5), ["acquire"]);
    finishDenial.resolve();
    allow.resolve(true);
    assert.equal((await held).status, 503);
    await stopping;
  } finally {
    allow.resolve(true);
    finishDenial.resolve();
    await restarted.stop();
  }
  assert.equal(projections, 2);
  assert.equal(opened, 6); // The refused handshake never acquired a resource.
  assert.equal(released.length, opened);
  assert.deepEqual(events.slice(5), ["acquire", "refusal settled", "release"]);
  assert.equal(process.listenerCount("beforeExit"), callbacks);
} finally {
  loaded.resolve();
  verify.resolve();
  finishRead.resolve();
  finishWrite.resolve();
  await active.stop();
}
