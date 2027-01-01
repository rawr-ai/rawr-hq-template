/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { closeSync, fstatSync, openSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createORPCClient, ORPCError, ResponseError, safe } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { asyncIteratorObject } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { openapi } from "@orpc/openapi";
import { implement, os, type RouterClient } from "@orpc/server";
import { getTracer } from "@orpc/shared";
import { Effect } from "effect";
import { Type } from "typebox";
import { decodeOpenTelemetryNodeConfig } from "../../../../../resources/telemetry/providers/opentelemetry-node/index";
import { defineOpenTelemetryNodeRuntimeProvider } from "../../../../../resources/telemetry/providers/opentelemetry-node/runtime";
import { TelemetryRuntimeResource } from "../../../../../resources/telemetry/runtime";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "../../src/app/index";
import {
  defineServerApiPlugin,
  defineServerInternalPlugin,
  type ServerPluginContext,
  useService,
} from "../../src/plugins/server/index";
import { defineWebAppPlugin } from "../../src/plugins/web/index";
import { createElysiaHarness, createWebRpcHarness } from "../../src/runtime/harnesses/elysia";
import { defineRuntimeProfile, providerSelection } from "../../src/runtime/profiles/index";
import { providerFx } from "../../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../../src/runtime/resources/index";
import {
  defineService,
  resourceDep,
  type ServiceConstructorInput,
  sealService,
} from "../../src/service/index";
import { standard } from "../../src/service/schema";
import { createRpcFetch } from "../../src/telemetry";
import { createFileService } from "./server/service/impl";

const root = await mkdtemp(join(tmpdir(), "habitat-server-runtime-"));
const received: { path: string; body: string }[] = [];
const collector = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    received.push({ path: new URL(request.url).pathname, body: await request.text() });
    return Response.json({});
  },
});
const endpoint = collector.url.origin;
const secret = "server-fixture-input-secret";
const observedTraceIds = new Set<string>();

function telemetryConfiguration(enabled: boolean) {
  const processIdentity = {
    serviceName: "server-native-proof",
    processRole: "server",
    processInstanceId: `native-${process.pid}`,
  };
  const exporter = (signal: string) => ({
    url: `${endpoint}/v1/${signal}`,
    headers: {},
    timeoutMilliseconds: 1000,
  });
  return decodeOpenTelemetryNodeConfig(
    enabled
      ? {
          enabled,
          processIdentity,
          defaultAttributes: {},
          exportedAttributePaths: [],
          exportedNames: ["authored.child", "rpc.client", "rpc.server", "rpc.read"],
          traces: exporter("traces"),
          constructionCleanupTimeoutMilliseconds: 1000,
        }
      : { enabled, processIdentity }
  );
}

async function run(enabled: boolean) {
  const events: string[] = [];
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const abortEntered = Promise.withResolvers<void>();
  const abortFinalized = Promise.withResolvers<void>();
  let fd = -1;
  let releases = 0;
  let abortFinalizers = 0;
  const file = defineRuntimeResource<"server.file", number>({
    id: "server.file",
    title: "File",
    purpose: "Native request lifetime",
  });
  const telemetry = requireResource({
    resource: TelemetryRuntimeResource,
    reason: "One process instrumentation lease",
  });
  let fetchFor!: (origin: string) => ReturnType<typeof createRpcFetch>;
  const fileProvider = defineRuntimeProvider({
    id: "server.file-provider",
    title: "File",
    provides: file,
    requires: [telemetry],
    build({ resources }) {
      const resource = resources.get(telemetry);
      assert.equal(resource.availability, enabled ? "available" : "disabled");
      fetchFor = (origin) => createRpcFetch(resource, { propagateTo: origin });
      return providerFx.acquireRelease({
        acquire: Effect.sync(() => {
          events.push("acquire");
          fd = openSync(join(root, `lease-${enabled}`), "wx");
          return fd;
        }),
        release: (value) =>
          Effect.sync(() => {
            assert.equal(value, fd);
            closeSync(value);
            events.push("release");
            releases++;
          }),
      });
    },
  });
  const service = createFileService(file);
  const services = { file: useService(service) };
  const base = os.$context<ServerPluginContext<typeof services>>();
  const echoSchema = standard(Type.Object({ value: Type.String() }));
  const router = {
    echo: base
      .meta(openapi({ method: "POST", path: "/echo" }))
      .input(echoSchema)
      .output(echoSchema)
      .handler(({ input }) => input),
    promise: base
      .meta(openapi({ method: "GET", path: "/promise" }))
      .output(standard(Type.String()))
      .handler(async () => "promise"),
    effect: base
      .meta(openapi({ method: "GET", path: "/effect" }))
      .output(standard(Type.String()))
      .effect(function* ({ context, signal }) {
        assert.equal(signal, context.request.signal);
        const client = context.clients.file.withInvocation({ invocation: undefined });
        return yield* client.read().pipe(Effect.withSpan("authored.child"));
      }),
    failure: base
      .meta(openapi({ method: "GET", path: "/failure" }))
      .errors({ FORBIDDEN: { data: standard(Type.Object({ reason: Type.String() })) } })
      .effect(function* ({ errors }) {
        return yield* Effect.fail(errors.FORBIDDEN({ data: { reason: "safe" } }));
      }),
    auth: base.meta(openapi({ method: "GET", path: "/auth" })).handler(({ context }) => {
      if (context.request.headers.get("authorization") !== "Bearer accepted")
        throw new ORPCError("UNAUTHORIZED");
      return "authorized";
    }),
    defect: base.meta(openapi({ method: "GET", path: "/defect" })).effect(function* () {
      return yield* Effect.die(new Error("safe-defect"));
    }),
    hold: base.meta(openapi({ method: "GET", path: "/hold" })).effect(function* ({ context }) {
      entered.resolve();
      return yield* Effect.promise(() => gate.promise).pipe(
        Effect.flatMap(() => context.clients.file.withInvocation({ invocation: undefined }).read()),
        Effect.onExit(() =>
          Effect.sync(() => {
            assert(fstatSync(fd).isFile());
            events.push("held-finalizer");
          })
        )
      );
    }),
    abort: base.meta(openapi({ method: "GET", path: "/abort" })).effect(function* ({
      context,
      signal,
    }) {
      assert.equal(signal, context.request.signal);
      abortEntered.resolve();
      return yield* Effect.never.pipe(
        Effect.onExit(() =>
          Effect.sync(() => {
            abortFinalizers++;
            abortFinalized.resolve();
          })
        )
      );
    }),
    nested: { default: base.output(standard(Type.String())).handler(() => "default") },
    lazy: base.lazy(async () => ({
      default: { nested: base.output(standard(Type.String())).handler(() => "lazy") },
    })),
  };
  const internal = {
    read: base.effect(function* ({ context }) {
      assert.equal(context.request.headers.has("traceparent"), enabled);
      return yield* Effect.succeed("internal").pipe(Effect.withSpan("rpc.read"));
    }),
    failure: router.failure,
    downstream: base
      .errors({ DOWNSTREAM: { data: standard(Type.Object({ retryable: Type.Boolean() })) } })
      .effect(function* ({ errors }) {
        return yield* Effect.fail(
          errors.DOWNSTREAM({ message: "Downstream unavailable", data: { retryable: true } })
        );
      }),
  };
  const publicPlugin = defineServerApiPlugin.factory()({
    capability: "native",
    services,
    resourceRequirements: [telemetry],
    routeBase: "/api",
    api: () => router,
  })();
  const createInternal = defineServerInternalPlugin.factory();
  const internalConfig = {
    services,
    resourceRequirements: [telemetry],
    internal: () => internal,
  };
  const internalPlugin = createInternal({
    ...internalConfig,
    capability: "native",
    routeBase: "/rpc",
  })();
  const gatewayPlugin = createInternal({
    ...internalConfig,
    capability: "gateway",
    routeBase: "/rpc-gateway",
    errorStatuses: { DOWNSTREAM: 502 },
  })();
  const validationPlugin = createInternal({
    ...internalConfig,
    capability: "validation",
    routeBase: "/rpc-validation",
    errorStatuses: { DOWNSTREAM: 422, FORBIDDEN: 404 },
  })();
  const app = defineApp({
    id: "native-server-proof",
    plugins: [publicPlugin, internalPlugin, gatewayPlugin, validationPlugin],
  });
  const profile = defineRuntimeProfile({
    id: "local",
    configSources: [{ kind: "test" }],
    harnesses: ["elysia", "second"],
    providers: [
      providerSelection({
        resource: TelemetryRuntimeResource,
        provider: defineOpenTelemetryNodeRuntimeProvider({
          releaseDeadline: () => ({ deadlineMonotonicMilliseconds: performance.now() + 2000 }),
        }),
        config: { kind: "runtime.config", key: "telemetry" },
      }),
      providerSelection({ resource: file, provider: fileProvider }),
    ],
  });
  const selected = defineProcessCatalog({ main: { id: "main", roles: ["server"] } }).main;
  const entrypoint = defineEntrypoint({
    id: "server",
    app,
    profile,
    process: selected,
    identity: {
      app: app.id,
      process: selected.id,
      entrypoint: "server",
      deployment: "test",
      source: "native-server-fixture",
    },
  });
  let firstOrigin: string | undefined;
  let secondOrigin: string | undefined;
  const firstNative = createElysiaHarness({
    id: "elysia",
    httpTracing: { trustRemoteParent: true },
    hostname: "127.0.0.1",
    port: 0,
    onListening(listener) {
      firstOrigin = listener.origin;
    },
    publicDocument: { path: "/openapi.json", info: { title: "Native proof", version: "1" } },
  });
  const secondNative = createElysiaHarness({
    id: "second",
    hostname: "127.0.0.1",
    port: 0,
    onListening(listener) {
      secondOrigin = listener.origin;
    },
    publicDocument: { path: "/openapi.json", info: { title: "No public selection", version: "1" } },
  });
  let instrumentation: ReturnType<typeof getTracer>;
  let nativeMounts = 0;
  function observeNative(descriptor: typeof firstNative) {
    return {
      ...descriptor,
      async mount(input: Parameters<typeof descriptor.mount>[0]) {
        if (nativeMounts++ === 0) instrumentation = getTracer();
        else assert.equal(getTracer(), instrumentation);
        const native = await descriptor.mount(input);
        let stopping: Promise<void> | undefined;
        return {
          ...native,
          stop: () =>
            (stopping ??= (async () => {
              await native.stop();
              assert(fstatSync(fd).isFile());
              events.push(`native-ended:${descriptor.id}`);
            })()),
        };
      },
    };
  }
  const host = observeNative(firstNative);
  const second = observeNative(secondNative);
  const process = await startApp(entrypoint, {
    sources: { appRoot: root, test: { telemetry: telemetryConfiguration(enabled) } },
    integrations: [
      { surface: "server/api", harness: host },
      { surface: "server/internal", harness: host },
      { surface: "server/api", harness: second },
    ],
    finalization: { policy: "waitForNativeStop", deadlineMs: 20 },
  });
  try {
    assert.equal(Boolean(instrumentation), enabled);
    assert.equal(nativeMounts, 2);
    assert(firstOrigin && secondOrigin, "Expected both API listeners");
    assert.notEqual(firstOrigin, secondOrigin);
    const url = firstOrigin;
    assert.equal(getTracer(), instrumentation);
    assert.equal((await fetch(`${secondOrigin}/missing`)).status, 404);
    assert.equal(await fetch(`${secondOrigin}/api/effect`).then((r) => r.json()), "file-live");
    const document = (await fetch(`${url}/openapi.json`).then((r) => r.json())) as {
      paths: Record<
        string,
        {
          post?: { requestBody?: unknown; responses: Record<string, unknown> };
          get?: { responses: Record<string, unknown> };
        }
      >;
    };
    assert(document.paths["/api/echo"]?.post?.requestBody);
    assert(document.paths["/api/echo"]?.post?.responses["200"]);
    assert(document.paths["/api/failure"]?.get?.responses["403"]);
    assert(document.paths["/api/nested/default"]);
    assert(document.paths["/api/lazy/nested"]);
    assert(!Object.keys(document.paths).some((path) => path.startsWith("/rpc")));
    const echo = await fetch(`${url}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: secret }),
    }).then((r) => r.json());
    assert.deepEqual(echo, { value: secret });
    assert.equal(await fetch(`${url}/api/promise`).then((r) => r.json()), "promise");
    assert.equal(await fetch(`${url}/api/effect`).then((r) => r.json()), "file-live");
    assert.equal(
      await fetch(`${url}/api/lazy/nested`, { method: "POST" }).then((r) => r.json()),
      "lazy"
    );
    const internalRoutes = [
      [gatewayPlugin, 502, 403],
      [validationPlugin, 422, 404],
      [internalPlugin, 400, 403],
    ] as const;
    await Promise.all(
      internalRoutes.map(async ([{ routeBase }, status, forbiddenStatus]) => {
        const client = createORPCClient<RouterClient<typeof internal>>(
          new RPCLink({ origin: url, url: routeBase, fetch: fetchFor(url) })
        );
        assert.equal(await client.read(), "internal");
        const { definedError: downstream } = await safe(client.downstream());
        assert(downstream);
        assert.equal(downstream.code, "DOWNSTREAM");
        assert.equal(downstream.message, "Downstream unavailable");
        assert.equal(downstream.data.retryable, true);
        assert(downstream.cause instanceof ResponseError);
        assert.equal(downstream.cause.response.status, status, routeBase);

        const { definedError: forbidden } = await safe(client.failure());
        assert(forbidden);
        assert.equal(forbidden.code, "FORBIDDEN");
        assert(forbidden.cause instanceof ResponseError);
        assert.equal(forbidden.cause.response.status, forbiddenStatus, routeBase);
      })
    );
    const failure = await fetch(`${url}/api/failure`);
    assert.equal(failure.status, 403);
    const failureBody = (await failure.json()) as { code: string; data: unknown };
    assert.equal(failureBody.code, "FORBIDDEN");
    assert.deepEqual(failureBody.data, { reason: "safe" });
    assert.equal((await fetch(`${url}/api/auth`)).status, 401);
    assert.equal(
      (await fetch(`${url}/api/auth`, { headers: { authorization: "Bearer accepted" } })).status,
      200
    );
    const defect = await fetch(`${url}/api/defect`);
    assert.equal(defect.status, 500);
    const defectBody = await defect.text();
    assert(!defectBody.includes("safe-defect"));
    assert(!defectBody.includes('"stack"'));
    assert(!defectBody.includes('"cause"'));
    const controller = new AbortController();
    const canceled = fetch(`${url}/api/abort`, { signal: controller.signal }).catch(
      (error) => error
    );
    await abortEntered.promise;
    controller.abort();
    assert.equal(((await canceled) as { name: string }).name, "AbortError");
    await Promise.race([
      abortFinalized.promise,
      Bun.sleep(2000).then(() => {
        throw Error("Native Effect abort did not finalize");
      }),
    ]);
    assert.equal(abortFinalizers, 1);
    const held = fetch(`${url}/api/hold`, { headers: { Connection: "close" } }).then((r) =>
      r.json()
    );
    await entered.promise;
    const stop = process.stop();
    assert.equal(process.stop(), stop);
    let settled = false;
    void stop.then(() => {
      settled = true;
    });
    await Bun.sleep(50);
    assert.equal(settled, false);
    assert.equal(releases, 0);
    assert(fstatSync(fd).isFile());
    const draining = process.finalization();
    assert.equal(draining.state, "draining");
    assert(draining.state === "draining");
    assert.equal(draining.deadlineExceeded, true);
    assert(draining.pendingNativeStop.includes("elysia"));
    await assert.rejects(fetch(`${url}/api/promise`, { headers: { Connection: "close" } }));
    gate.resolve();
    assert.equal(await held, "file-live");
    await stop;
    assert.equal(releases, 1);
    assert(events.indexOf("held-finalizer") < events.indexOf("release"));
    assert(events.indexOf("native-ended:elysia") < events.indexOf("release"));
    assert(events.indexOf("native-ended:second") < events.indexOf("release"));
    assert.equal(getTracer(), undefined);
    const catalog = process.catalog();
    const procedures = catalog.diagnostics.filter(
      (record) => record.code === "server.procedure.settled"
    );
    assert(procedures.length >= 10);
    assert(!catalog.diagnostics.some((record) => record.code === "observation.unsupported"));
    assert(!JSON.stringify(catalog).includes(secret));
    assert.deepEqual(catalog.executionRecords, []);
    for (const procedure of procedures) {
      const payload = procedure.payload as { path: string[]; traceId?: string };
      if (enabled) {
        assert.match(payload.traceId!, /^[0-9a-f]{32}$/);
        observedTraceIds.add(payload.traceId!);
      } else assert.equal(payload.traceId, undefined);
    }
  } finally {
    gate.resolve();
    await process.stop();
  }
  return { enabled, releases, abortFinalizers, nativeHandles: 2 };
}

// Cut the TCP connection only after a real event and a blocked second service read.
async function verifyWebRpcDrain() {
  const events: string[] = [];
  const blocked = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const verifying = Promise.withResolvers<void>();
  const finishWeb = Promise.withResolvers<void>();
  const nativeEnded = Promise.withResolvers<void>();
  const feed = defineRuntimeResource<"web.feed", Set<string>>({
    id: "web.feed",
    title: "Feed",
    purpose: "Live stream subscriptions",
  });
  const provider = defineRuntimeProvider({
    id: "web.source",
    title: "Source",
    provides: feed,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.sync(() => new Set<string>()),
        release: (active) =>
          Effect.sync(() => {
            assert.equal(active.size, 0);
            events.push("release");
          }),
      }),
  });
  const definition = defineService({ id: "feed", deps: { feed: resourceDep(feed) } });
  const contract = definition.oc.router({
    watch: definition.oc.output(asyncIteratorObject(standard(Type.String()))),
  });
  const base = implement(contract).$context<
    WithEffectContext<never> & { deps: ServiceConstructorInput<typeof definition>["deps"] }
  >();
  const view = base.router({
    watch: base.watch.effect(function* ({ context: { deps }, signal }) {
      assert(signal);
      return (async function* () {
        deps.feed.add("client");
        try {
          yield "first-event";
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                events.push("abort");
                resolve();
              },
              { once: true }
            );
            blocked.resolve();
          });
        } finally {
          assert(deps.feed.delete("client"));
          cleaning.resolve();
          await finish.promise;
          events.push("finalized");
        }
      })();
    }),
  });
  const services = { feed: useService(sealService(definition, { view })) };
  const internal = defineServerInternalPlugin.factory()({
    capability: "feed",
    services,
    routeBase: "/rpc",
    internal: () => ({
      watch: os.$context<ServerPluginContext<typeof services>>().effect(function* ({
        context,
        signal,
      }) {
        assert.equal(signal, context.request.signal);
        return yield* context.clients.feed.withInvocation({}).watch(undefined, { signal });
      }),
    }),
  })();
  const web = defineWebAppPlugin.factory()({
    capability: "feed",
    routes: [
      {
        id: "home",
        path: "/",
        module: async () => {
          throw Error("Unexpected browser import");
        },
      },
    ],
  })();
  await writeFile(join(root, "index.html"), "Feed");
  const app = defineApp({ id: "feed", plugins: [internal, web] });
  const { main } = defineProcessCatalog({ main: { id: "main", roles: ["server", "web"] } });
  let url!: URL;
  const http = createWebRpcHarness({
    id: "http",
    hostname: "127.0.0.1",
    port: 0,
    rpcBase: internal.routeBase,
    web: { plugin: web, directory: pathToFileURL(root) },
    onListening(bound) {
      url = bound;
      events.push("listen");
    },
    async admitHttp(request) {
      if (request.method === "GET") {
        verifying.resolve();
        await finishWeb.promise;
        events.push("web");
      }
      return true as const;
    },
  });
  const host = {
    ...http,
    async mount(input: Parameters<typeof http.mount>[0]) {
      const native = await http.mount(input);
      return {
        ...native,
        async stop() {
          await native.stop();
          events.push("stop");
          nativeEnded.resolve();
        },
      };
    },
  };
  const failure = Error("later mount failed");
  const late = {
    id: "late",
    roles: ["server"] as const,
    surfaces: [],
    async mount() {
      throw failure;
    },
  };
  const start = (rollback: boolean) =>
    startApp(
      defineEntrypoint({
        id: "main",
        app,
        process: main,
        identity: {
          app: app.id,
          process: main.id,
          entrypoint: "main",
          deployment: "test",
          source: "feed",
        },
        profile: defineRuntimeProfile({
          id: "test",
          harnesses: rollback ? [host.id, late.id] : [host.id],
          providers: [providerSelection({ resource: feed, provider })],
        }),
      }),
      {
        sources: { appRoot: root },
        finalization: { policy: "waitForNativeStop", deadlineMs: 20 },
        integrations: [
          { surface: "web/app", harness: host },
          { surface: "server/internal", harness: host },
          ...(rollback ? [{ surface: "none" as const, harness: late }] : []),
        ],
      }
    );
  async function rebind() {
    const server = Bun.serve({
      hostname: url.hostname,
      port: Number(url.port),
      reusePort: false,
      id: null,
      fetch: () => new Response(),
    });
    await server.stop(false);
  }
  const running = await start(false);
  const socket = connect(Number(url.port), url.hostname);
  const first = Promise.withResolvers<void>();
  let wire = "";
  socket.on("error", first.reject);
  socket.on("data", (chunk) => {
    wire += chunk.toString();
    if (wire.includes("first-event")) first.resolve();
  });
  const timeout = AbortSignal.timeout(5000);
  const deadline = new Promise<never>((_, reject) =>
    timeout.addEventListener("abort", () =>
      reject(Error("Web RPC drain timed out: " + events.join(", ")))
    )
  );
  try {
    assert.equal((await running.health("readiness")).status, "passing");
    socket.write(
      "POST /rpc/watch HTTP/1.1\r\nHost: " +
        url.host +
        "\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
    );
    await Promise.race([Promise.all([first.promise, blocked.promise]), deadline]);
    assert.match(wire, /text\/event-stream/);
    const page = fetch(url, { headers: { connection: "close" } });
    await Promise.race([verifying.promise, deadline]);
    socket.destroy();
    await Promise.race([cleaning.promise, deadline]);
    assert.deepEqual(events, ["listen", "abort"]);
    const stop = running.stop();
    assert.equal(running.stop(), stop);
    assert.throws(() => running.health("readiness"), TypeError);
    await Bun.sleep(40);
    const state = running.finalization();
    assert(state.state === "draining" && state.deadlineExceeded);
    assert.deepEqual(state.pendingNativeStop, ["http"]);
    await assert.rejects(fetch(url, { headers: { connection: "close" } }));
    finishWeb.resolve();
    assert.equal((await Promise.race([page, deadline])).status, 503);
    await Promise.race([nativeEnded.promise, deadline]);
    // Let process finalization advance beyond the native stop while the service still owns work.
    await Bun.sleep(0);
    const waiting = running.finalization();
    assert(waiting.state === "draining");
    assert.deepEqual(waiting.pendingNativeStop, []);
    assert.deepEqual(events, ["listen", "abort", "web", "stop"]);
    finish.resolve();
    await Promise.race([stop, deadline]);
    assert.deepEqual(events, ["listen", "abort", "web", "stop", "finalized", "release"]);
    await rebind();
  } finally {
    socket.destroy();
    finishWeb.resolve();
    finish.resolve();
    await Promise.race([running.stop(), deadline]);
  }
  events.length = 0;
  await assert.rejects(start(true), (error) => error === failure);
  assert.deepEqual(events, ["listen", "stop", "release"]);
  await rebind();
}

try {
  await verifyWebRpcDrain();
  const enabled = await run(true);
  assert.deepEqual(new Set(received.map(({ path }) => path)), new Set(["/v1/traces"]));
  const traces = received
    .filter((item) => item.path === "/v1/traces")
    .map((item) => item.body)
    .join("\n");
  assert(traces.includes("@orpc/opentelemetry"));
  assert(traces.includes("authored.child"));
  assert(traces.includes("server-native-proof"));
  assert(!traces.includes(secret));
  type Span = {
    name: string;
    kind: number;
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    scope: string;
  };
  const spans: Span[] = [];
  for (const record of received.filter((item) => item.path === "/v1/traces")) {
    const batch = JSON.parse(record.body) as {
      resourceSpans: {
        resource: { attributes: { key: string; value: { stringValue?: string } }[] };
        scopeSpans: { scope: { name: string }; spans: Omit<Span, "scope">[] }[];
      }[];
    };
    for (const resource of batch.resourceSpans) {
      assert(
        resource.resource.attributes.some(
          (attribute) =>
            attribute.key === "service.name" &&
            attribute.value.stringValue === "server-native-proof"
        )
      );
      for (const scope of resource.scopeSpans)
        for (const span of scope.spans) spans.push({ ...span, scope: scope.scope.name });
    }
  }
  const child = spans.find((span) => span.name === "authored.child");
  assert(child);
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const clients = spans.filter((span) => span.name === "rpc.client");
  assert.equal(clients.length, 9);
  for (const client of clients) {
    assert.equal(client.kind, 3);
    const peers = spans.filter(
      (span) => span.name === "rpc.server" && span.traceId === client.traceId
    );
    assert.equal(peers.length, 1);
    assert.equal(peers[0]!.kind, 2);
    assert.equal(peers[0]!.parentSpanId, client.spanId);
  }
  // An extra extraction in the oRPC handler would turn the operation into a sibling.
  const reads = spans.filter((span) => span.name === "rpc.read");
  assert.equal(reads.length, 3);
  for (const read of reads) {
    let current: Span | undefined = read;
    while (current?.parentSpanId && current.name !== "rpc.server")
      current = byId.get(current.parentSpanId);
    assert.equal(current?.name, "rpc.server");
    assert(clients.some((client) => client.traceId === read.traceId));
  }
  let ancestor = child.parentSpanId ? byId.get(child.parentSpanId) : undefined;
  let nativeAncestor = false;
  while (ancestor) {
    assert.equal(ancestor.traceId, child.traceId);
    nativeAncestor ||= ancestor.scope === "@orpc/opentelemetry";
    ancestor = ancestor.parentSpanId ? byId.get(ancestor.parentSpanId) : undefined;
  }
  assert(nativeAncestor, "Authored Effect span must descend from the real native oRPC span");
  const exportedTraceIds = new Set(spans.map((span) => span.traceId));
  for (const id of observedTraceIds)
    assert(
      exportedTraceIds.has(id),
      "Every native procedure observation correlates to actual OTLP receipt"
    );
  const before = received.length;
  const disabled = await run(false);
  assert.equal(received.length, before);
  console.log(
    JSON.stringify({ proof: "native-server", enabled, disabled, otlpRequests: received.length })
  );
} finally {
  await collector.stop(false);
  await rm(root, { recursive: true, force: true });
}
