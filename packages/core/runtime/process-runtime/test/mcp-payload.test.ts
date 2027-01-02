import { expect, test } from "bun:test";
import type { WithEffectContext } from "@orpc/effect";
import "@orpc/effect/extensions/effect";
import { createRouterClient, os } from "@orpc/server";
import { Cause, Context, Effect, Layer, Runtime } from "effect";
import { McpSchema, McpServer } from "effect/ai";

import { compileRuntimePlan } from "../../compiler/src/compile-runtime-plan";
import {
  defineRuntimeProvider,
  defineRuntimeResource,
  providerFx,
  providerSelection,
  type RuntimeResourceMap,
  requireResource,
} from "../../definition/src/index";
import {
  defineServerMcpPlugin,
  type ServerMcpPluginContext,
  type ServerMcpPluginDefinition,
} from "../../definition/src/server-mcp-plugin";
import { readRuntimeDerivationHandoff } from "../../derivation/src/index";
import { deriveServerFixture } from "../../derivation/test/helpers/server-source-fixture";
import { ProvisionedResourceValues } from "../../substrate/effect/src/provider-lifecycle";
import { provisionProcess } from "../../substrate/effect/src/provision-process";
import type { ProvisionedProcess } from "../../substrate/effect/src/provisioned-process";
import { createElysiaApiAdapter, createMcpAdapter, createProcessRuntime } from "../src/index";
import {
  type Continuation,
  createInvocationTracker,
  type InvocationTracker,
} from "../src/invocation-tracker";
import { createMcpHttpExchange, createMcpMountPayload } from "../src/mcp-payload";
import { createServiceClientAssembly } from "../src/service-client-assembly";
import type { BoundServiceBindingMap } from "../src/surface-adapter";

function gate() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("MCP lowering selects the exact compiled source and leaves registration cold", async () => {
  let registered = 0;
  const plugin = defineServerMcpPlugin({
    capability: "admission",
    services: {},
    register() {
      registered++;
      return Layer.empty;
    },
  });
  const derivation = deriveServerFixture([plugin]);
  const compilation = compileRuntimePlan({ derivation });
  const provisioned = await provisionProcess({
    compilation,
    bootgraph: {
      kind: "bootgraph.ordered",
      modules: [],
      order: [],
      rollbackOrder: [],
      releaseOrder: [],
    },
    sources: { appRoot: import.meta.dir },
  });
  const runtime = await createProcessRuntime({
    compilation,
    provisioned,
    descriptorTable: derivation.executionDescriptorTable,
  });
  const surface = compilation.plan.surfaces[0]!;
  const harness = "mcp-test";
  const adapter = createMcpAdapter({ harness });
  try {
    expect(() => runtime.lower({ ...surface }, adapter)).toThrow(TypeError);
    expect(() => runtime.lower(surface, createElysiaApiAdapter({ harness }))).toThrow(TypeError);
    expect(() =>
      runtime.lower(surface, {
        ...adapter,
        lower(input) {
          const nativeMcp = input.nativeMcp!;
          return adapter.lower({ ...input, nativeMcp: { ...nativeMcp, plan: { ...surface } } });
        },
      })
    ).toThrow(TypeError);
    const lowered = runtime.lower(surface, adapter);
    expect(registered).toBe(0);
    expect(lowered.payload.kind).toBe("server/mcp");
    expect(lowered.observations).toEqual([
      { kind: "surface.lowered", surfacePlanId: surface.surfacePlanId, executionIds: [] },
    ]);
    await lowered.payload.serve(
      (registrations) =>
        Effect.provide(Effect.void, Layer.provide(registrations, McpServer.McpServer.layer)),
      new AbortController().signal
    );
    expect(registered).toBe(1);
  } finally {
    await runtime.stop();
  }
});

test("MCP registration cleanup can read its selected resource until the mount settles", async () => {
  const ready = gate();
  const events: string[] = [];
  const resource = defineRuntimeResource<"mcp.mount-cleanup", string>({
    id: "mcp.mount-cleanup",
    title: "MCP registration cleanup resource",
    purpose: "Verify the selected resource survives the native mount scope",
  });
  const requirement = requireResource({ resource, reason: "Read during registration cleanup" });
  const provider = defineRuntimeProvider({
    id: "mcp.mount-cleanup-provider",
    title: "MCP registration cleanup provider",
    provides: resource,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.succeed("ready"),
        release: () => Effect.sync(() => void events.push("provider released")),
      }),
  });
  let captured: RuntimeResourceMap | undefined;
  const plugin = defineServerMcpPlugin({
    capability: "registration-cleanup",
    services: {},
    resourceRequirements: [requirement],
    register({ resources }) {
      captured = resources;
      return Layer.effectDiscard(
        Effect.acquireRelease(Effect.void, () =>
          Effect.sync(() => void events.push(resources.get(requirement)))
        )
      );
    },
  });
  const derivation = deriveServerFixture(
    [plugin],
    ["server"],
    [providerSelection({ resource, provider })]
  );
  const compilation = compileRuntimePlan({ derivation });
  const node = compilation.plan.bootgraphInput.nodes[0]!;
  const key = {
    kind: "boot.resource-key" as const,
    selectionId: node.selectionId,
    resourceId: node.resource.resourceId,
    lifetime: node.resource.lifetime,
  };
  const provisioned = await provisionProcess({
    compilation,
    bootgraph: {
      kind: "bootgraph.ordered",
      modules: [
        {
          kind: "boot.resource-module",
          key,
          providerId: node.providerId,
          dependencies: [],
        },
      ],
      order: [key],
      rollbackOrder: [key],
      releaseOrder: [key],
    },
    sources: { appRoot: import.meta.dir },
  });
  const runtime = await createProcessRuntime({
    compilation,
    provisioned,
    descriptorTable: derivation.executionDescriptorTable,
  });
  const { payload } = runtime.lower(
    compilation.plan.surfaces[0]!,
    createMcpAdapter({ harness: "mcp-test" })
  );
  const controller = new AbortController();
  const mount = payload.serve(
    (registrations) =>
      Effect.sync(ready.resolve).pipe(
        Effect.andThen(Effect.never),
        Effect.provide(Layer.provide(registrations, McpServer.McpServer.layer))
      ),
    controller.signal
  );
  try {
    await Promise.race([
      ready.promise,
      mount.then(() => {
        throw new Error("MCP fixture stopped before startup.");
      }),
    ]);
    if (captured === undefined) throw new Error("MCP plugin did not receive its resources.");
    const resources = captured;
    expect(resources.get(requirement)).toBe("ready");
    const stopping = runtime.stop();
    controller.abort();
    await mount;
    expect(() => resources.get(requirement)).toThrow(TypeError);
    await stopping;
    expect(events).toEqual(["ready", "provider released"]);
  } finally {
    controller.abort();
    await Promise.allSettled([mount, runtime.stop()]);
  }
});

function managedRuntimeFixture(): ProvisionedProcess["managedRuntime"] {
  const context = Context.make(ProvisionedResourceValues, {
    has: () => true,
    get: () => "process-private",
  });
  return {
    kind: "managed-runtime.handle",
    processId: "mcp-test",
    context,
    run: Effect.runPromiseWith(context),
    runExit: Effect.runPromiseExitWith(context),
    dispose: async () => {},
  };
}

const noCapabilities = {
  clients: {},
  resources: () => ({
    has: () => false,
    get(): never {
      throw new TypeError("This fixture has no resource requirements.");
    },
  }),
};

function selectMcpSource(register: ServerMcpPluginDefinition["register"] = () => Layer.empty) {
  const plugin = defineServerMcpPlugin({
    capability: "admission",
    services: {},
    register,
  });
  const derivation = deriveServerFixture([plugin]);
  const source = readRuntimeDerivationHandoff(derivation).serverSources[0]?.[1];
  if (source?.kind !== "server/mcp") throw new Error("Expected a selected MCP source.");
  return source;
}

test("MCP serve leaves registration and host cold when stopped before registration", async () => {
  const admission = createInvocationTracker();
  const controller = new AbortController();
  const managedRuntime = managedRuntimeFixture();
  const runExit = Effect.runPromiseExitWith(managedRuntime.context);
  let starts = 0;
  let registrations = 0;
  let hostCalls = 0;
  const source = selectMcpSource(() => {
    registrations++;
    return Layer.empty;
  });
  const payload = createMcpMountPayload({
    source,
    ...noCapabilities,
    admission,
    managedRuntime: {
      ...managedRuntime,
      runExit: (program, options) => {
        starts++;
        controller.abort();
        return runExit(program, options);
      },
    },
  });
  const host = () => {
    hostCalls++;
    return Effect.void;
  };
  await payload.serve(host, AbortSignal.abort());
  expect(starts).toBe(0);
  await payload.serve(host, controller.signal);
  await admission.closeAndDrain();
  expect({ starts, registrations, hostCalls }).toEqual({
    starts: 1,
    registrations: 0,
    hostCalls: 0,
  });
});

function toolCaller(server: typeof McpServer.McpServer.Service) {
  const clientInfo = { name: "fixture", version: "1.0.0" };
  const client = McpSchema.McpServerClient.of({
    clientId: 1,
    protocolVersion: "2025-11-25",
    clientInfo,
    clientCapabilities: {},
    initializePayload: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo },
    getClient: Effect.die("This fixture does not issue reverse requests."),
  });
  return (name: string) =>
    Effect.provideService(
      server.callTool({ name, arguments: {} }),
      McpSchema.McpServerClient,
      client
    );
}

function serveTools(
  admission: InvocationTracker,
  signal: AbortSignal,
  tools: (context: ServerMcpPluginContext) => Record<string, Effect.Effect<unknown>>,
  clients: BoundServiceBindingMap = {}
) {
  const payload = createMcpMountPayload({
    admission,
    clients,
    resources: noCapabilities.resources,
    managedRuntime: managedRuntimeFixture(),
    source: selectMcpSource((context) =>
      Layer.effectDiscard(
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          for (const [name, handler] of Object.entries(tools(context))) {
            yield* server.addTool({
              annotations: Context.empty(),
              tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
              handle: () => Effect.as(handler, new McpSchema.CallToolResult({ content: [] })),
            });
          }
        })
      )
    ),
  });
  const ready = Promise.withResolvers<ReturnType<typeof toolCaller>>();
  const mount = payload.serve(
    (registrations) =>
      Effect.gen(function* () {
        ready.resolve(toolCaller(yield* McpServer.McpServer));
        return yield* Effect.never;
      }).pipe(Effect.provide(Layer.provideMerge(registrations, McpServer.McpServer.layer))),
    signal
  );
  const started = Promise.race([
    ready.promise,
    mount.then(() => {
      throw new Error("MCP mount ended before registration.");
    }),
  ]);
  return { mount, started };
}

test("an HTTP exchange joins interrupted native service cleanup independently of its siblings", async () => {
  const admission = createInvocationTracker();
  const assembly = createServiceClientAssembly(admission);
  const entered = gate();
  const cleaning = gate();
  const finish = gate();
  const service = {
    read: os.$context<WithEffectContext<never>>().effect(function* () {
      entered.resolve();
      yield* Effect.onInterrupt(Effect.never, () =>
        Effect.promise(() => {
          cleaning.resolve();
          return finish.promise;
        })
      );
    }),
  };
  const controller = new AbortController();
  const { mount, started } = serveTools(admission, controller.signal, () => ({
    hold: Effect.suspend(() => {
      const client = assembly.bind({
        context: () => ({}),
        createNativeClient: (options) => createRouterClient(service, options),
      });
      return client.read().pipe(Effect.orDie);
    }),
    fast: Effect.void,
  }));
  const held = createMcpHttpExchange();
  const sibling = createMcpHttpExchange();
  const request = new AbortController();
  try {
    const call = await started;
    const pending = Effect.runPromiseExit(Effect.provideContext(call("hold"), held.context), {
      signal: request.signal,
    });
    await entered.promise;
    request.abort();
    await cleaning.promise;
    expect((await pending)._tag).toBe("Failure");
    const drain = held.closeAndDrain();
    expect(held.closeAndDrain()).toBe(drain);
    let settled = false;
    void drain.then(() => {
      settled = true;
    });
    const late = await Effect.runPromiseWith(held.context)(Effect.flip(call("fast")));
    expect(late.code).toBe(-32000);
    await Effect.runPromiseWith(sibling.context)(call("fast"));
    await sibling.closeAndDrain();
    expect(settled).toBe(false);
    finish.resolve();
    await drain;
    expect(settled).toBe(true);
  } finally {
    finish.resolve();
    request.abort();
    controller.abort();
    await Promise.all([held.closeAndDrain(), sibling.closeAndDrain(), mount]);
    await admission.closeAndDrain();
  }
});

test("HTTP acquisition and service binding require the exchange's own live mount", async () => {
  const admission = createInvocationTracker();
  const exchange = createMcpHttpExchange();
  const unused = createMcpHttpExchange();
  await unused.closeAndDrain();
  let bindings = 0;
  const clients: BoundServiceBindingMap = {
    probe: {
      kind: "service.client.construction-bound",
      serviceId: "probe",
      withInvocation() {
        bindings++;
      },
    },
  };
  const controller = new AbortController();
  let foreign: (() => void) | undefined;
  const a = serveTools(
    admission,
    controller.signal,
    ({ clients }) => {
      const bind = () => clients.probe!.withInvocation({ invocation: {} });
      foreign = bind;
      return { bind: Effect.sync(bind) };
    },
    clients
  );
  const b = serveTools(
    admission,
    controller.signal,
    ({ clients }) => ({
      bind: Effect.sync(() => {
        clients.probe!.withInvocation({ invocation: {} });
        expect(foreign).toThrow("inside an active MCP handler");
      }),
    }),
    clients
  );
  const other = createMcpHttpExchange();
  try {
    const [first, second] = await Promise.all([a.started, b.started]);
    const run = Effect.runPromiseWith(exchange.context);
    await run(first("bind"));
    await run(first("bind"));
    expect((await run(Effect.flip(second("bind")))).code).toBe(-32000);
    await Effect.runPromiseWith(other.context)(second("bind"));
    await exchange.closeAndDrain();
    expect((await run(Effect.flip(first("bind")))).code).toBe(-32000);
    const late = await Effect.runPromiseWith(unused.context)(Effect.flip(first("bind")));
    expect(late.code).toBe(-32000);
    expect(bindings).toBe(3);
  } finally {
    controller.abort();
    await Promise.all([exchange.closeAndDrain(), other.closeAndDrain(), a.mount, b.mount]);
    await admission.closeAndDrain();
  }
});

test("MCP middleware admits fresh roots, keeps the handler lease through cleanup, and closes new work", async () => {
  const admission = createInvocationTracker();
  const listenersReady = gate();
  const checkLateCall = gate();
  const lateCallChecked = gate();
  const cleanupEntered = gate();
  const cleanupRelease = gate();
  let held: Continuation | undefined;
  let fast: Continuation | undefined;
  let finalizing: Continuation | undefined;
  let fastCalls = 0;
  let descendants = 0;
  const payload = createMcpMountPayload({
    source: selectMcpSource(() =>
      Layer.effectDiscard(
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          yield* server.addTool({
            annotations: Context.empty(),
            tool: new McpSchema.Tool({ name: "hold", inputSchema: { type: "object" } }),
            handle: () =>
              Effect.scoped(
                Effect.gen(function* () {
                  held = admission.captureContinuation();
                  yield* Effect.addFinalizer(() =>
                    Effect.gen(function* () {
                      const parent = admission.captureContinuation();
                      finalizing = parent;
                      cleanupEntered.resolve();
                      yield* Effect.promise(() => cleanupRelease.promise);
                      yield* Effect.promise(() =>
                        admission.run(async () => {
                          descendants++;
                        }, parent)
                      );
                    })
                  );
                  return yield* Effect.never;
                })
              ),
          });
          yield* server.addTool({
            annotations: Context.empty(),
            tool: new McpSchema.Tool({ name: "fast", inputSchema: { type: "object" } }),
            handle: () =>
              Effect.sync(() => {
                fastCalls++;
                fast = admission.captureContinuation();
                return new McpSchema.CallToolResult({ content: [] });
              }),
          });
        })
      )
    ),
    ...noCapabilities,
    admission,
    managedRuntime: managedRuntimeFixture(),
  });
  const controller = new AbortController();
  const mount = payload.serve(
    (registrations) =>
      Effect.gen(function* () {
        const context = yield* Effect.context();
        expect(Context.getOrUndefined(context, ProvisionedResourceValues)).toBeUndefined();
        const server = yield* McpServer.McpServer;
        const call = toolCaller(server);
        yield* Effect.forkChild(call("hold"), { startImmediately: true });
        yield* call("fast");
        listenersReady.resolve();
        yield* Effect.promise(() => checkLateCall.promise);
        const error = yield* Effect.flip(call("fast"));
        expect(error.code).toBe(-32000);
        lateCallChecked.resolve();
        return yield* Effect.never;
      }).pipe(Effect.provide(Layer.provideMerge(registrations, McpServer.McpServer.layer))),
    controller.signal
  );
  function beforeMountEnds(promise: Promise<void>): Promise<void> {
    return Promise.race([
      promise,
      mount.then(() => {
        throw new Error("Native mount settled before the expected fixture event.");
      }),
    ]);
  }
  try {
    await beforeMountEnds(listenersReady.promise);
    expect(held).toBeDefined();
    expect(fast).toBeDefined();
    expect(held).not.toBe(fast);
    expect(() => admission.assertAdmission(fast)).toThrow(TypeError);
    let drained = false;
    const drain = admission.closeAndDrain().then(() => {
      drained = true;
    });
    checkLateCall.resolve();
    await beforeMountEnds(lateCallChecked.promise);
    expect(fastCalls).toBe(1);
    controller.abort();
    await beforeMountEnds(cleanupEntered.promise);
    expect(drained).toBe(false);
    cleanupRelease.resolve();
    await mount;
    await drain;
    expect(finalizing).toBe(held);
    expect(descendants).toBe(1);
    expect(() => admission.assertAdmission(held)).toThrow(TypeError);
  } finally {
    controller.abort();
    cleanupRelease.resolve();
    await Promise.allSettled([mount, admission.closeAndDrain()]);
  }
});

test("MCP serve preserves transport cleanup defects during a stop interruption", async () => {
  const started = gate();
  const cleaning = gate();
  const release = gate();
  const cleanupDefect = new Error("Transport cleanup failed.");
  const admission = createInvocationTracker();
  const payload = createMcpMountPayload({
    source: selectMcpSource(),
    ...noCapabilities,
    admission,
    managedRuntime: managedRuntimeFixture(),
  });
  const controller = new AbortController();
  const mount = payload.serve(
    () =>
      Effect.ensuring(
        Effect.sync(started.resolve).pipe(Effect.andThen(Effect.never)),
        Effect.promise(async () => {
          cleaning.resolve();
          await release.promise;
        }).pipe(Effect.andThen(Effect.die(cleanupDefect)))
      ),
    controller.signal
  );
  const result = mount.catch((error) => error);
  try {
    await started.promise;
    controller.abort();
    await cleaning.promise;
    let drained = false;
    const drain = admission.closeAndDrain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    release.resolve();
    expect(await result).toBe(cleanupDefect);
    await drain;
  } finally {
    controller.abort();
    release.resolve();
    await result;
  }
});

test("MCP serve accepts EOF only when each interrupt carries exit code zero", async () => {
  const admission = createInvocationTracker();
  const payload = createMcpMountPayload({
    source: selectMcpSource(),
    ...noCapabilities,
    admission,
    managedRuntime: managedRuntimeFixture(),
  });
  const { signal } = new AbortController();
  const nativeInterrupt = (fiberId: number, code: number) =>
    Cause.annotate(Cause.interrupt(fiberId), Context.make(Runtime.InterruptExitCode, code));
  const eof = nativeInterrupt(1, 0);
  const defect = new Error("Transport failed during EOF.");
  try {
    await expect(
      payload.serve(() => Effect.failCause(Cause.combine(eof, nativeInterrupt(2, 0))), signal)
    ).resolves.toBeUndefined();
    for (const cause of [
      Cause.interrupt(1),
      Cause.combine(eof, Cause.interrupt(2)),
      Cause.combine(eof, nativeInterrupt(2, 1)),
    ]) {
      await expect(payload.serve(() => Effect.failCause(cause), signal)).rejects.toBeInstanceOf(
        Error
      );
    }
    await expect(
      payload.serve(() => Effect.failCause(Cause.combine(eof, Cause.die(defect))), signal)
    ).rejects.toBe(defect);
  } finally {
    await admission.closeAndDrain();
  }
});
