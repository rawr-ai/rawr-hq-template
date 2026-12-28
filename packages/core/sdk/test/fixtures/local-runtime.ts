import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { setImmediate, setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type NativeIntegration,
  type StartedProcess,
  startApp,
} from "@habitat-ai/sdk/app";
import { defineServerApiPlugin, type ServerPluginContext } from "@habitat-ai/sdk/plugins/server";
import "@habitat-ai/sdk/plugins/server/effect";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, resourceDep, sealService, serviceDep } from "@habitat-ai/sdk/service";
import { ORPCError } from "@orpc/client";
import { type as schemaType } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { openapi } from "@orpc/openapi";
import { createRouterClient, implement, os } from "@orpc/server";
import { Effect, Queue, Semaphore } from "effect";
import { Type } from "typebox";

type Mode = "first" | "read" | "drain" | "contend";
type Actor = { actor: "local" | "interactive" };
const sourceError = "local fixture source lost";

async function makeFixture(
  options: {
    recover?: boolean;
    pending?: boolean;
    failMount?: boolean;
    duplicate?: boolean;
    failSubscribe?: boolean;
    heldPass?: "source" | "defect";
  } = {}
) {
  const queue = await Effect.runPromise(Queue.sliding<void, string>(1));
  const events: string[] = [];
  const passes: Array<() => unknown> = [];
  const subscriptionStarted = Promise.withResolvers<void>();
  const firstHeld = Promise.withResolvers<void>();
  const finishFirst = Promise.withResolvers<void>();
  const firstFailed = Promise.withResolvers<void>();
  const drainHeld = Promise.withResolvers<void>();
  const finalizerStarted = Promise.withResolvers<void>();
  const finishFinalizer = Promise.withResolvers<void>();
  const interactiveWaiting = Promise.withResolvers<void>();
  const interactiveHeld = Promise.withResolvers<void>();
  const finishInteractive = Promise.withResolvers<void>();
  let constructions = 0;
  let bindings = 0;
  const lease = { open: false, subscribed: false, queue };
  const resource = defineRuntimeResource<"local.lease", typeof lease>({
    id: "local.lease",
    title: "Local fixture lease",
    purpose: "Observe the source and writer lifetimes",
  });
  const requirement = requireResource({ resource, reason: "Open the local source" });
  const provider = defineRuntimeProvider({
    id: "local.fixture-provider",
    title: "Local fixture provider",
    provides: resource,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.sync(() => {
          lease.open = true;
          events.push("provider-acquired");
          return lease;
        }),
        release: (value) =>
          Effect.sync(() => {
            assert(value.open);
            assert(!value.subscribed);
            value.open = false;
            events.push("provider-released");
          }),
      }),
  });
  const definition = defineService({
    id: "local.fixture-writer",
    invocation: RuntimeSchema.fromTypeBox(
      Type.Object({
        actor: Type.Union([Type.Literal("local"), Type.Literal("interactive")]),
      })
    ),
    deps: { lease: resourceDep(resource) },
  });
  const contract = definition.oc.router({
    write: definition.oc
      .input(schemaType<Mode>())
      .output(schemaType<string>())
      .errors({
        RETRY: { data: schemaType<{ reason: string }>() },
        FORBIDDEN: { data: schemaType<{ reason: string }>() },
      }),
  });
  const service = sealService(definition, {
    contract,
    construct: ({ clients, deps }) => {
      assert.equal(deps.lease, lease);
      assert(deps.lease.open);
      constructions++;
      const lock = Semaphore.makeUnsafe(1);
      const native = implement(contract).$context<Actor & WithEffectContext<never>>();
      const router = native.router({
        write: native.write.effect(function* ({ input, context, errors }) {
          const { actor } = context;
          if (actor === "interactive" && (input === "first" || input === "drain")) {
            return yield* Effect.fail(errors.FORBIDDEN({ data: { reason: "local only" } }));
          }
          if (input === "contend") interactiveWaiting.resolve();
          return yield* lock.withPermit(
            Effect.gen(function* () {
              assert(deps.lease.open);
              events.push(`${actor}:${input}`);
              if (input === "first") {
                firstHeld.resolve();
                yield* Effect.promise(() => finishFirst.promise);
                return yield* Effect.fail(errors.RETRY({ data: { reason: "fixture retry" } }));
              }
              if (input === "drain") {
                drainHeld.resolve();
                return yield* Effect.never.pipe(
                  Effect.onInterrupt(() =>
                    Effect.gen(function* () {
                      finalizerStarted.resolve();
                      yield* Effect.promise(() => finishFinalizer.promise);
                      assert(deps.lease.open && deps.lease.subscribed);
                      events.push("local-finalized");
                    })
                  )
                );
              }
              if (input === "contend") {
                interactiveHeld.resolve();
                yield* Effect.promise(() => finishInteractive.promise);
                assert(deps.lease.open);
                events.push("interactive-completed");
              }
              return actor;
            })
          );
        }),
      });
      return {
        kind: "service.client.construction-bound",
        serviceId: definition.id,
        withInvocation: ({ invocation }) => {
          bindings++;
          return clients.bind({
            context: () => ({ actor: invocation.actor }),
            createNativeClient: (clientOptions) => createRouterClient(router, clientOptions),
          });
        },
      };
    },
  });
  const services = { writer: useService(service) };
  assert.equal(serviceDep(service).service, service);
  assert.equal(services.writer.serviceId, service.serviceId);
  const local = defineServerLocalPlugin({
    capability: "reconcile",
    instance: "fixture",
    services,
    resourceRequirements: [requirement],
    subscribe: ({ resources }) =>
      Effect.gen(function* () {
        const source = resources.get(requirement);
        assert.equal(source, lease);
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            assert(source.open);
            source.subscribed = true;
            events.push("subscribe");
            subscriptionStarted.resolve();
          }),
          () =>
            Queue.shutdown(source.queue).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  assert(source.open);
                  source.subscribed = false;
                  events.push("unsubscribe");
                })
              )
            )
        );
        if (options.pending) return yield* Effect.never;
        if (options.failSubscribe) return yield* Effect.fail(sourceError);
        return source.queue;
      }),
    run: ({ clients, resources, execution, telemetry }) =>
      Effect.gen(function* () {
        assert.equal(resources.get(requirement), lease);
        assert(lease.open && lease.subscribed);
        assert.equal(execution.role, "server");
        assert.equal(execution.surface, "server/local");
        const previous = passes.at(-1);
        if (previous) assert.throws(previous, /expired/);
        passes.push(() => resources.get(requirement));
        yield* telemetry.event("local fixture pass");
        const attempt = passes.length;
        if (options.heldPass && attempt === 2) {
          drainHeld.resolve();
          return yield* Effect.never.pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                finalizerStarted.resolve();
                yield* Effect.promise(() => finishFinalizer.promise);
                assert(lease.open && lease.subscribed);
                events.push("local-finalized");
                if (options.heldPass === "defect") return yield* Effect.die(sourceError);
              })
            )
          );
        }
        const mode = !options.recover || attempt === 2 ? "read" : attempt === 1 ? "first" : "drain";
        const client = clients.writer.withInvocation({ invocation: { actor: "local" } });
        if (false) {
          // @ts-expect-error The selected writer carries its exact service input.
          void client.write("unknown-mode");
          // @ts-expect-error The service defines the invocation shape.
          void clients.writer.withInvocation({ invocation: { actor: "unknown-actor" } });
        }
        yield* client.write(mode).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              assert(error instanceof ORPCError && error.code === "RETRY");
              events.push("typed-failure");
              firstFailed.resolve();
            })
          )
        );
      }),
  });
  const apiHandler = os.$context<ServerPluginContext<typeof services>>();
  const route = (path: `/${string}`, mode: Mode) =>
    apiHandler
      .meta(openapi({ method: "GET", path }))
      .output(schemaType<string>())
      .errors({ FORBIDDEN: { data: schemaType<{ reason: string }>() } })
      .effect(function* ({ context }) {
        return yield* context.clients.writer
          .withInvocation({
            invocation: { actor: "interactive" },
          })
          .write(mode);
      });
  const api = defineServerApiPlugin.factory()({
    capability: "interactive",
    services,
    routeBase: "/api",
    api: () => ({
      read: route("/read", "read"),
      contend: route("/contend", "contend"),
      denied: route("/denied", "drain"),
    }),
  })();
  const app = defineApp({ id: "local.fixture", plugins: [local, api] });
  const localIdentity = { pluginId: local.id, instance: "fixture" };
  const apiIdentity = { pluginId: api.id };
  const processes = defineProcessCatalog({
    standalone: { id: "standalone", roles: ["server"], pluginIdentities: [localIdentity] },
    cohosted: { id: "cohosted", roles: ["server"], pluginIdentities: [localIdentity, apiIdentity] },
    excluded: { id: "excluded", roles: ["server"], pluginIdentities: [apiIdentity] },
  });

  async function start(selection: keyof typeof processes, localFirst = true) {
    const process = processes[selection];
    const integrations: NativeIntegration[] = [];
    const localId = localFirst ? "first-local" : "second-local";
    const apiId = localFirst ? "second-api" : "first-api";
    let url: string | undefined;
    if (selection !== "excluded") {
      const localHost = createLocalHarness({ id: localId });
      integrations.push({
        surface: "server/local",
        harness: {
          ...localHost,
          mount(input) {
            events.push("mount:local");
            return localHost.mount(input);
          },
        },
      });
    }
    if (options.duplicate)
      integrations.push({
        surface: "server/local",
        harness: createLocalHarness({ id: "duplicate" }),
      });
    if (selection !== "standalone") {
      const apiHost = createElysiaHarness({
        id: apiId,
        hostname: "127.0.0.1",
        port: 0,
        onListening(listener) {
          url = new URL("/api", listener).href;
        },
        publicDocument: { path: "/openapi.json", info: { title: "Local proof", version: "1" } },
      });
      integrations.push({
        surface: "server/api",
        harness: {
          ...apiHost,
          async mount(input) {
            if (options.failMount) throw new Error("Synthetic mount failure");
            const handle = await apiHost.mount(input);
            events.push("mount:api");
            return {
              ...handle,
              stop: () => {
                events.push("stop:api");
                return handle.stop();
              },
            };
          },
        },
      });
    }
    assert.deepEqual(events, []);
    assert.equal(constructions, 0);
    const started = await startApp(
      defineEntrypoint({
        id: selection,
        app,
        process,
        profile: defineRuntimeProfile({
          id: "local-fixture",
          harnesses: integrations.map(({ harness }) => harness.id).sort(),
          providers: [providerSelection({ provider })],
        }),
        identity: {
          app: app.id,
          process: process.id,
          entrypoint: selection,
          deployment: "fixture",
          source: "local-runtime",
        },
      }),
      {
        sources: { appRoot: tmpdir() },
        integrations,
        finalization: { policy: "waitForNativeStop", deadlineMs: options.heldPass ? 0 : 250 },
      }
    );
    return { started, localId, apiId, url };
  }

  return {
    queue,
    events,
    passes,
    lease,
    start,
    constructions: () => constructions,
    bindings: () => bindings,
    subscriptionStarted,
    firstHeld,
    finishFirst,
    firstFailed,
    drainHeld,
    finalizerStarted,
    finishFinalizer,
    interactiveWaiting,
    interactiveHeld,
    finishInteractive,
    unblock() {
      finishFirst.resolve();
      finishFinalizer.resolve();
      finishInteractive.resolve();
    },
  };
}

async function localStatus(started: StartedProcess, id: string, kind: "readiness" | "liveness") {
  const report = (await started.health(kind)).reports.find(({ harnessId }) => harnessId === id);
  assert(report, `Expected a ${kind} report for ${id}`);
  return report.status;
}

async function until(predicate: () => Promise<boolean>, description: string) {
  const end = performance.now() + 3000;
  while (!(await predicate())) {
    assert(performance.now() < end, description);
    await setImmediate();
  }
}

async function request(url: string, path: string, expectedStatus: number) {
  const response = await fetch(`${url}/${path}`, { headers: { connection: "close" } });
  assert.equal(response.status, expectedStatus);
  return await response.json();
}

async function testCohosted(localFirst: boolean, loseSource = false) {
  const fixture = await makeFixture({ recover: true });
  const { started, localId, apiId, url } = await fixture.start("cohosted", localFirst);
  let contender: Promise<unknown> | undefined;
  try {
    assert(url, "Expected the cohosted API listener");
    await fixture.firstHeld.promise;
    assert.deepEqual(fixture.events.slice(0, 4), [
      "provider-acquired",
      ...(localFirst ? ["mount:local", "mount:api"] : ["mount:api", "mount:local"]),
      "subscribe",
    ]);
    assert.equal(await localStatus(started, localId, "liveness"), "passing");
    assert.equal(await localStatus(started, localId, "readiness"), "failing");
    if (localFirst) assert(Queue.offerUnsafe(fixture.queue, undefined));
    const denial = await request(url, "denied", 403);
    assert(denial && typeof denial === "object" && "code" in denial);
    assert.equal(denial.code, "FORBIDDEN");
    assert.equal(Queue.sizeUnsafe(fixture.queue), localFirst ? 1 : 0);
    assert.equal(fixture.passes.length, 1);
    fixture.finishFirst.resolve();
    if (!localFirst) {
      await fixture.firstFailed.promise;
      await until(
        async () =>
          (await started.health("readiness")).reports
            .find(({ harnessId }) => harnessId === localId)
            ?.findings.some(({ code }) => code === "local.pass.failed") === true,
        "a typed failure should be visible while waiting for the application to retry"
      );
      assert.equal(await request(url, "read", 200), "interactive");
      assert.equal(fixture.passes.length, 1);
      assert.equal(await localStatus(started, localId, "readiness"), "failing");
      assert(Queue.offerUnsafe(fixture.queue, undefined));
    }
    await until(
      async () => (await localStatus(started, localId, "readiness")) === "passing",
      "the wake during the failed first pass must yield a successful follow-up"
    );
    assert.equal(Queue.sizeUnsafe(fixture.queue), 0);
    assert.deepEqual(
      (await started.health("readiness")).reports.find(({ harnessId }) => harnessId === localId)
        ?.findings,
      []
    );
    assert.deepEqual(
      fixture.events.filter((event) => event === "typed-failure" || event.startsWith("local:")),
      ["local:first", "typed-failure", "local:read"]
    );
    assert.equal(fixture.passes.length, 2);
    for (const read of fixture.passes) assert.throws(read, /expired/);
    assert.equal(fixture.constructions(), 1);

    if (loseSource) {
      assert(await Effect.runPromise(Queue.fail(fixture.queue, sourceError)));
      await until(
        async () => (await localStatus(started, localId, "liveness")) === "failing",
        "the local owner must report source failure"
      );
      const liveness = await started.health("liveness");
      assert.equal(
        liveness.reports.find(({ harnessId }) => harnessId === apiId)?.status,
        "passing"
      );
      assert.equal(await localStatus(started, localId, "readiness"), "failing");
      assert(!JSON.stringify(liveness).includes(sourceError));
      assert.equal(await request(url, "read", 200), "interactive");
      assert.equal(fixture.passes.length, 2);
      await assert.rejects(started.stop(), (error) => !String(error).includes(sourceError));
      assert(fixture.events.includes("unsubscribe"));
      assert.equal(fixture.events.at(-1), "provider-released");
      return;
    }

    assert(Queue.offerUnsafe(fixture.queue, undefined));
    await fixture.drainHeld.promise;
    assert(Queue.offerUnsafe(fixture.queue, undefined));
    contender = request(url, "contend", 200);
    void contender.catch(() => {});
    await fixture.interactiveWaiting.promise;
    assert(!fixture.events.includes("interactive:contend"));
    assert.equal(Queue.sizeUnsafe(fixture.queue), 1);
    const stop = started.stop();
    assert.equal(started.stop(), stop);
    await fixture.finalizerStarted.promise;
    // Let the interrupted caller unwind while the service's own cleanup is still blocked.
    await setImmediate();
    assert(
      !fixture.events.includes("unsubscribe"),
      "the subscription must outlive service cleanup"
    );
    assert(!fixture.events.includes("interactive:contend"));
    assert(fixture.lease.open && fixture.lease.subscribed);
    fixture.finishFinalizer.resolve();
    await fixture.interactiveHeld.promise;
    await until(
      async () => fixture.events.includes("unsubscribe"),
      "local cleanup must not depend on the admitted interactive call"
    );
    assert(fixture.lease.open);
    fixture.finishInteractive.resolve();
    assert.equal(await contender, "interactive");
    await stop;
    assert.equal(fixture.passes.length, 3);
    assert.equal(fixture.events.at(-1), "provider-released");
    assert(
      fixture.events.indexOf("local-finalized") < fixture.events.indexOf("interactive:contend")
    );
    assert(fixture.events.indexOf("local-finalized") < fixture.events.indexOf("unsubscribe"));
    assert(fixture.events.includes("interactive-completed"));
  } finally {
    fixture.unblock();
    await contender?.catch(() => {});
    if (loseSource) await started.stop().catch(() => {});
    else await started.stop();
  }
}

async function testStandalone(idle: boolean) {
  const fixture = await makeFixture();
  const { started, localId } = await fixture.start("standalone");
  try {
    await until(
      async () => (await localStatus(started, localId, "readiness")) === "passing",
      "the standalone process must reconcile"
    );
    assert.deepEqual(fixture.events, [
      "provider-acquired",
      "mount:local",
      "subscribe",
      "local:read",
    ]);
    assert.equal(fixture.constructions(), 1);
  } catch (error) {
    await started.stop();
    throw error;
  }
  if (idle) {
    console.log("local fixture ready");
    return;
  }
  await started.stop();
  assert.deepEqual(fixture.events.slice(-2), ["unsubscribe", "provider-released"]);
}

async function testStandaloneKeepalive() {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--idle"], {
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  try {
    assert.equal((await lines[Symbol.asyncIterator]().next()).value, "local fixture ready");
    // The idle child has no input, test timer, scheduler or network listener.
    await Promise.race([
      closed.then(() => assert.fail("The standalone process exited while its source was live")),
      setTimeout(100),
    ]);
  } finally {
    lines.close();
    child.kill();
    await closed;
  }
}

async function testPendingAndExcluded() {
  const pending = await makeFixture({ pending: true });
  const { started, localId } = await pending.start("standalone");
  try {
    await pending.subscriptionStarted.promise;
    assert.notEqual(await localStatus(started, localId, "liveness"), "passing");
    assert.notEqual(await localStatus(started, localId, "readiness"), "passing");
    assert.equal(pending.constructions(), 1);
    assert.equal(pending.bindings(), 0);
    assert.deepEqual(pending.passes, []);
  } finally {
    await started.stop();
  }
  assert.deepEqual(pending.events.slice(-2), ["unsubscribe", "provider-released"]);

  const excluded = await makeFixture();
  const selection = await excluded.start("excluded");
  try {
    assert(selection.url, "Expected the selected API listener");
    assert.equal(await request(selection.url, "read", 200), "interactive");
    assert.deepEqual(excluded.events, ["provider-acquired", "mount:api", "interactive:read"]);
    assert.deepEqual(excluded.passes, []);
  } finally {
    await selection.started.stop();
  }
}

async function testHeldPass(heldPass: "source" | "defect") {
  const fixture = await makeFixture({ heldPass });
  const { started, localId } = await fixture.start("standalone");
  try {
    await until(
      async () => (await localStatus(started, localId, "readiness")) === "passing",
      "first pass"
    );
    assert(Queue.offerUnsafe(fixture.queue, undefined));
    await fixture.drainHeld.promise;
    assert(Queue.offerUnsafe(fixture.queue, undefined));
    if (heldPass === "source") {
      // Immediate shutdown discards the buffered wake even while a pass is active.
      await Effect.runPromise(Queue.shutdown(fixture.queue));
      await fixture.finalizerStarted.promise;
      assert.equal(await localStatus(started, localId, "liveness"), "failing");
      assert.equal(await localStatus(started, localId, "readiness"), "failing");
    }
    const stopping = started.stop();
    await fixture.finalizerStarted.promise;
    const state = started.finalization();
    assert(state.state === "draining" && state.deadlineExceeded);
    assert(state.pendingNativeStop.includes(localId));
    assert(fixture.lease.open && fixture.lease.subscribed);
    fixture.finishFinalizer.resolve();
    await assert.rejects(stopping, (error) => !String(error).includes(sourceError));
    assert.equal(fixture.passes.length, 2);
    assert.deepEqual(fixture.events.slice(-3), [
      "local-finalized",
      "unsubscribe",
      "provider-released",
    ]);
  } finally {
    fixture.unblock();
    await started.stop().catch(() => {});
  }
}

async function testIndependentOccurrences() {
  const slow = Promise.withResolvers<void>();
  const wakes = await Effect.runPromise(Queue.sliding<void>(1));
  let attempts = 0;
  const fast = defineServerLocalPlugin({
    capability: "refresh",
    instance: "fast",
    services: {},
    subscribe: () => Effect.acquireRelease(Effect.succeed(wakes), Queue.shutdown),
    run: () => (++attempts === 2 ? Effect.fail("retry") : Effect.void),
  });
  const held = defineServerLocalPlugin({
    capability: "refresh",
    instance: "held",
    services: {},
    subscribe: () => Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),
    run: () => Effect.promise(() => slow.promise),
  });
  const app = defineApp({ id: "independent", plugins: [fast, held] });
  const { server } = defineProcessCatalog({
    server: { id: "server", roles: ["server"], harness: "local" },
  });
  const entrypoint = defineEntrypoint({
    id: "both",
    app,
    process: server,
    profile: defineRuntimeProfile({ id: "local", providers: [] }),
    identity: {
      app: app.id,
      process: server.id,
      entrypoint: "both",
      deployment: "fixture",
      source: "test",
    },
  });
  const started = await startApp(entrypoint, {
    sources: { appRoot: tmpdir() },
    integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 500 },
  });
  const report = async () => (await started.health("readiness")).reports[0]!;
  try {
    await until(
      async () => (await localStatus(started, "local", "liveness")) === "passing",
      "both subscribed"
    );
    await until(async () => attempts === 1, "first occurrence ran while its sibling was held");
    assert.equal((await report()).status, "failing");
    slow.resolve();
    await until(async () => (await report()).status === "passing", "both first successes");
    assert(Queue.offerUnsafe(wakes, undefined));
    await until(
      async () => (await report()).findings.some(({ code }) => code === "local.pass.failed"),
      "typed failure visible"
    );
    assert.equal((await report()).status, "passing");
    assert(Queue.offerUnsafe(wakes, undefined));
    await until(async () => attempts === 3 && !(await report()).findings.length, "warning cleared");
  } finally {
    slow.resolve();
    await started.stop();
  }
}

async function testBufferedFailure(stopDuringPass: boolean) {
  const fixture = await makeFixture({ recover: true });
  const { started, localId } = await fixture.start("standalone");
  try {
    await fixture.firstHeld.promise;
    assert(Queue.offerUnsafe(fixture.queue, undefined));
    // Effect preserves the buffer on fail. The queue is Closing and refuses new offers.
    assert(await Effect.runPromise(Queue.fail(fixture.queue, sourceError)));
    assert(!Queue.offerUnsafe(fixture.queue, undefined));
    assert.equal(await localStatus(started, localId, "liveness"), "failing");
    if (!stopDuringPass) {
      fixture.finishFirst.resolve();
      await until(
        async () => fixture.events.includes("unsubscribe"),
        "the driver should refuse the stale buffered wake and release the closed source"
      );
    }
    await assert.rejects(started.stop(), (error) => !String(error).includes(sourceError));
    assert.equal(fixture.passes.length, 1);
    assert.deepEqual(fixture.events.slice(-2), ["unsubscribe", "provider-released"]);
  } finally {
    fixture.unblock();
    await started.stop().catch(() => {});
  }
}

async function testStartupFailures() {
  const duplicate = await makeFixture({ duplicate: true });
  await assert.rejects(duplicate.start("standalone"), /multiple drivers/);
  assert.deepEqual(duplicate.events, []);

  const rollback = await makeFixture({ failMount: true });
  await assert.rejects(rollback.start("cohosted"), /Synthetic mount failure/);
  assert.deepEqual(rollback.events, ["provider-acquired", "mount:local", "provider-released"]);

  for (const failSubscribe of [true, false]) {
    const fixture = await makeFixture({ failSubscribe });
    if (!failSubscribe) await Effect.runPromise(Queue.shutdown(fixture.queue));
    const { started, localId } = await fixture.start("standalone");
    try {
      await until(
        async () => fixture.events.includes("unsubscribe"),
        "expected subscription release"
      );
      assert.equal(await localStatus(started, localId, "liveness"), "failing");
      assert.equal(await localStatus(started, localId, "readiness"), "failing");
      assert.deepEqual(fixture.passes, []);
    } finally {
      await assert.rejects(started.stop(), (error) => !String(error).includes(sourceError));
    }
    assert.equal(fixture.events.at(-1), "provider-released");
  }
}

if (process.argv.includes("--idle")) {
  await testStandalone(true);
} else {
  await testStandalone(false);
  await testStandaloneKeepalive();
  await testPendingAndExcluded();
  await testCohosted(true);
  await testCohosted(false);
  await testCohosted(true, true);
  await testStartupFailures();
  await testBufferedFailure(false);
  await testBufferedFailure(true);
  await testIndependentOccurrences();
  await testHeldPass("source");
  await testHeldPass("defect");
  console.log("local fixture complete");
}
