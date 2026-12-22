/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { NodeStdio } from "@effect/platform-node";
import { ORPCError } from "@orpc/client";
import { type as schemaType } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { createRouterClient, implement } from "@orpc/server";
import { Context, Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect";
import { McpClient, McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { Type } from "typebox";

import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "../../src/app/index";
import "../../src/plugins/server/effect/index";
import { defineServerMcpPlugin, useService } from "../../src/plugins/server/index";
import { createMcpHarness, type McpHarnessConfig } from "../../src/runtime/harnesses/mcp";
import { defineRuntimeProfile, providerSelection } from "../../src/runtime/profiles/index";
import { providerFx } from "../../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../../src/runtime/resources/index";
import { RuntimeSchema } from "../../src/runtime/schema";
import { defineService, resourceDep, sealService } from "../../src/service/index";

class Caller extends Context.Service<Caller, { readonly actor: string }>()("fixture/mcp/Caller") {}

function actorFor(token: string | null | undefined) {
  if (token === "fixture-alice") return "alice";
  if (token === "fixture-bob") return "bob";
  return undefined;
}

const parameters = Schema.Struct({
  mode: Schema.Literals(["hold", "probe", "fail", "read", "drain"]),
});
const output = Schema.Struct({ actor: Schema.String, providerValue: Schema.String });
const failure = Schema.Struct({ code: Schema.Literal("MISSING"), message: Schema.String });
const tools = Toolkit.make(
  Tool.make("inspect", { parameters, success: output, failure, dependencies: [Caller] })
);
const writerTools = Toolkit.make(Tool.make("write", { success: Schema.String }));
const skillUri = "skill://fixture/inspect/SKILL.md";
const skill = McpServer.skill({
  uri: skillUri,
  files: {
    "SKILL.md":
      "---\nname: inspect\ndescription: Inspect fixture caller identity\n---\n\nCall inspect.\n",
  },
});
const protocol = McpProtocol.v2026_07_28;

interface FixtureLease {
  open: boolean;
  readonly providerValue: string;
}

interface FixtureOptions {
  readonly log?: (message: string) => Effect.Effect<void>;
}

function connect(url: URL, token: string) {
  return Effect.gen(function* () {
    const transport = yield* McpClient.http({
      url: url.href,
      protocol,
      headers: { authorization: token },
    });
    return yield* McpClient.make({
      name: "fixture-client",
      version: "1",
      extensions: { skills: true },
    }).pipe(Effect.provideService(McpClient.Transport, transport));
  });
}

const makeFixture = Effect.fnUntraced(function* (
  resolveActor: (token: string | undefined) => string | undefined,
  options: FixtureOptions = {}
) {
  const log = options.log ?? (() => Effect.void);
  const held = yield* Deferred.make<void>();
  const probing = yield* Deferred.make<void>();
  const canceled = yield* Deferred.make<void>();
  const heldDuringStop = yield* Deferred.make<void>();
  const finalizerEntered = yield* Deferred.make<FixtureLease>();
  const releaseFinalizer = yield* Deferred.make<void>();
  const events: string[] = [];
  const lifecycle: string[] = [];

  const lease = defineRuntimeResource<"mcp.fixture-lease", FixtureLease>({
    id: "mcp.fixture-lease",
    title: "MCP fixture lease",
    purpose: "Observe service and registration cleanup before release",
  });
  const requirement = requireResource({ resource: lease, reason: "Verify registration lifetime" });
  const provider = defineRuntimeProvider({
    id: "mcp.fixture-provider",
    title: "Fixture lease provider",
    provides: lease,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.gen(function* () {
          yield* log("MCP fixture provider acquired");
          lifecycle.push("acquired");
          return { open: true, providerValue: "fixture-provider-value" };
        }),
        release: (value) =>
          Effect.gen(function* () {
            assert(value.open);
            value.open = false;
            lifecycle.push("provider-released");
            yield* log("MCP fixture provider released");
          }),
      }),
  });
  const serviceDefinition = defineService({
    id: "mcp.fixture-service",
    deps: { lease: resourceDep(lease) },
    invocation: RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() })),
  });
  const contract = serviceDefinition.oc.router({
    inspect: serviceDefinition.oc
      .input(schemaType<typeof parameters.Type>())
      .output(schemaType<typeof output.Type>())
      .errors({ MISSING: { data: schemaType<{ message: string }>() } }),
  });
  const service = sealService(serviceDefinition, {
    contract,
    construct: ({ clients, deps }) => {
      const native = implement(contract).$context<{ actor: string } & WithEffectContext<never>>();
      const router = native.router({
        inspect: native.inspect.effect(function* ({ input: { mode }, context: { actor }, errors }) {
          assert(deps.lease.open);
          events.push(`${mode}:${actor}`);
          yield* log("MCP fixture service called");
          if (mode === "fail")
            return yield* Effect.fail(errors.MISSING({ data: { message: "No fixture record" } }));
          if (mode === "hold" || mode === "drain") {
            return yield* Effect.gen(function* () {
              yield* Deferred.succeed(mode === "hold" ? held : heldDuringStop, undefined);
              yield* log("MCP fixture held service entered");
              return yield* Effect.never;
            }).pipe(
              Effect.onInterrupt(() =>
                Effect.gen(function* () {
                  assert(deps.lease.open);
                  if (mode === "drain") {
                    events.push(`finalizing:${actor}`);
                    yield* Deferred.succeed(finalizerEntered, deps.lease);
                    yield* Deferred.await(releaseFinalizer);
                    assert(deps.lease.open);
                    events.push(`finalized:${actor}`);
                    return;
                  }
                  events.push(`interrupt:${actor}`);
                  yield* Deferred.succeed(canceled, undefined);
                })
              )
            );
          }
          if (mode === "probe") {
            yield* Deferred.succeed(probing, undefined);
            yield* Deferred.await(canceled);
          }
          return { actor, providerValue: deps.lease.providerValue };
        }),
      });
      return {
        kind: "service.client.construction-bound",
        serviceId: serviceDefinition.id,
        withInvocation: ({ invocation }) =>
          clients.bind({
            context: () => ({ actor: invocation.actor }),
            createNativeClient: (options) => createRouterClient(router, options),
          }),
      };
    },
  });
  const identifyCaller = McpServer.middleware<{ provides: Caller }>()((effect, { headers }) => {
    const actor = resolveActor(headers["authorization"]);
    return actor === undefined
      ? Effect.fail(
          new McpSchema.McpErrorBase({ code: -32001, message: "Unknown fixture caller." })
        )
      : Effect.provideService(effect, Caller, { actor });
  });
  type PluginOptions = { instance: "reader" | "writer" };
  const plugin = defineServerMcpPlugin.factory<PluginOptions>()(({ instance }: PluginOptions) => ({
    capability: "fixture",
    instance,
    services: { fixture: useService(service) },
    resourceRequirements: [requirement],
    register({ clients, resources }) {
      if (instance === "writer") {
        lifecycle.push("writer-register-called");
        return McpServer.toolkit(writerTools).pipe(
          Layer.provide(writerTools.toLayer({ write: () => Effect.succeed("written") }))
        );
      }
      const registrationLease = resources.get(requirement);
      assert(registrationLease.open);
      assert.throws(
        () => clients.fixture.withInvocation({ invocation: { actor: "premature" } }),
        /active MCP handler/
      );
      lifecycle.push("register-called");
      const handlers = tools.toLayer(
        Effect.gen(function* () {
          yield* log("MCP fixture registrations acquired");
          lifecycle.push("registered");
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              assert.equal(resources.get(requirement), registrationLease);
              assert(registrationLease.open);
              lifecycle.push("registration-released");
            })
          );
          return {
            inspect: (input) =>
              Effect.gen(function* () {
                const { actor } = yield* Caller;
                yield* log("MCP fixture tool called");
                return yield* clients.fixture
                  .withInvocation({ invocation: { actor } })
                  .inspect(input)
                  .pipe(
                    Effect.catch((error) => {
                      assert(error instanceof ORPCError && error.code === "MISSING");
                      const { data } = error;
                      assert(
                        typeof data === "object" &&
                          data !== null &&
                          "message" in data &&
                          typeof data.message === "string"
                      );
                      return Effect.fail(failure.make({ code: "MISSING", message: data.message }));
                    })
                  );
              }),
          };
        })
      );
      const registration = McpServer.toolkit(tools).pipe(
        Layer.provide(identifyCaller.layer),
        Layer.provide(handlers)
      );
      return Layer.merge(skill, registration);
    },
  }));
  const reader = plugin({ instance: "reader" });
  const app = defineApp({
    id: "mcp.fixture",
    plugins: [plugin({ instance: "writer" }), reader],
  });
  const profile = defineRuntimeProfile({
    id: "local",
    providers: [providerSelection({ provider })],
    harnesses: ["mcp"],
  });
  const processes = defineProcessCatalog({
    reader: {
      id: "reader",
      roles: ["server"],
      pluginIdentities: [{ pluginId: reader.id, instance: "reader" }],
    },
    all: { id: "all", roles: ["server"] },
  });
  return {
    held,
    probing,
    heldDuringStop,
    finalizerEntered,
    releaseFinalizer,
    events,
    lifecycle,
    start(transport: McpHarnessConfig["transport"], processKey: keyof typeof processes = "reader") {
      const process = processes[processKey];
      const entrypoint = defineEntrypoint({
        id: "mcp",
        app,
        process,
        profile,
        identity: {
          app: app.id,
          process: process.id,
          entrypoint: "mcp",
          deployment: "test",
          source: "mcp-runtime-fixture",
        },
      });
      const harness = createMcpHarness({
        id: "mcp",
        name: "fixture",
        version: "1",
        protocols: [protocol],
        transport,
      });
      return Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            startApp(entrypoint, {
              sources: { appRoot: tmpdir() },
              integrations: [{ surface: "server/mcp", harness }],
              finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
            }),
          catch: (error) => error,
        }),
        (started) => Effect.promise(() => started.stop())
      );
    },
  };
});

const runtimeReady = ["acquired", "register-called", "registered"];
const runtimeReleased = [...runtimeReady, "registration-released", "provider-released"];

const runHttp = Effect.gen(function* () {
  const listening = Promise.withResolvers<URL>();
  const transport = {
    kind: "http",
    hostname: "127.0.0.1",
    port: 0,
    path: "/mcp",
    admit: (request) =>
      actorFor(request.headers.get("authorization")) === undefined
        ? new Response(null, { status: 401 })
        : true,
    onListening: listening.resolve,
  } satisfies McpHarnessConfig["transport"];
  const {
    held,
    probing,
    heldDuringStop,
    finalizerEntered,
    releaseFinalizer,
    events,
    lifecycle,
    start,
  } = yield* makeFixture(actorFor);
  const refusal = yield* Effect.flip(start(transport, "all"));
  assert(refusal instanceof TypeError);
  assert.match(refusal.message, /requires exactly one selected server\/mcp catalogue/);
  assert.deepEqual(lifecycle, []);

  const runtime = yield* start(transport);
  const url = yield* Effect.promise(() => listening.promise);
  assert(url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port);
  assert.equal(url.pathname, "/mcp");
  assert.deepEqual(lifecycle, runtimeReady);

  const alice = yield* connect(url, "fixture-alice");
  const bob = yield* connect(url, "fixture-bob");
  const discovered = yield* alice.listTools();
  assert.deepEqual(
    discovered.map(({ name }) => name),
    ["inspect"]
  );
  const [tool] = discovered;
  assert(tool?.outputSchema);
  const refusedWrite = yield* Effect.flip(
    alice.callTool({ tool: new McpSchema.Tool({ name: "write", inputSchema: { type: "object" } }) })
  );
  assert(refusedWrite.reason._tag === "ProtocolError");
  assert.equal(refusedWrite.reason.code, McpSchema.INVALID_PARAMS_ERROR_CODE);
  assert.equal(refusedWrite.reason.description, "Tool 'write' not found");

  assert.deepEqual(
    (yield* alice.listSkills()).map(({ uri }) => uri),
    [skillUri]
  );
  const document = yield* alice.readSkillResource({
    skill: yield* alice.getSkill({ uri: skillUri }),
    uri: skillUri,
  });
  assert(document.contents.some((part) => "text" in part && part.text.includes("Call inspect.")));

  const invalid = yield* alice.callTool({ tool, arguments: { mode: 42 } });
  assert(invalid.isError);
  assert.deepEqual(invalid._meta?.["website.effect/toolError"], { kind: "invalidInput" });
  assert.deepEqual(events, []);
  const failed = yield* Effect.flip(
    alice.callTool({ tool, arguments: { mode: "fail" }, schema: output })
  );
  assert(failed.reason._tag === "ToolError");
  const { result } = failed.reason;
  assert(result.isError);
  assert.deepEqual(result._meta?.["website.effect/toolError"], { kind: "failure" });
  const [block] = result.content;
  assert(block?.type === "text");
  assert.deepEqual(Schema.decodeUnknownSync(Schema.fromJsonString(failure))(block.text), {
    code: "MISSING",
    message: "No fixture record",
  });

  const hold = yield* alice
    .callTool({ tool, arguments: { mode: "hold", actor: "bob" } })
    .pipe(Effect.forkChild);
  yield* Deferred.await(held);
  const probe = yield* bob
    .callTool({
      tool,
      arguments: { mode: "probe", actor: "alice" },
      schema: output,
    })
    .pipe(Effect.forkChild);
  yield* Deferred.await(probing);
  const denied = yield* Effect.flip(
    connect(url, "unknown").pipe(Effect.flatMap((client) => client.listTools()))
  );
  assert(denied.reason._tag === "HttpError" && denied.reason.status === 401);
  const unknownCaller = yield* McpClient.http({
    url,
    protocol,
    headers: { authorization: "unknown" },
  });
  const deniedCall = yield* Effect.flip(
    unknownCaller.request(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: tool.name,
          arguments: { mode: "read" },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
            "io.modelcontextprotocol/clientInfo": { name: "unknown-fixture-client", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
      tool
    )
  );
  assert(deniedCall.reason._tag === "HttpError" && deniedCall.reason.status === 401);
  assert.deepEqual(events, ["fail:alice", "hold:alice", "probe:bob"]);
  yield* Fiber.interrupt(hold);
  assert(Exit.hasInterrupts(yield* Fiber.await(hold)));
  assert.deepEqual(yield* Fiber.join(probe), {
    actor: "bob",
    providerValue: "fixture-provider-value",
  });
  const callerEvents = ["fail:alice", "hold:alice", "probe:bob", "interrupt:alice"];
  assert.deepEqual(events, callerEvents);

  const admitted = yield* bob
    .callTool({ tool, arguments: { mode: "drain" } })
    .pipe(Effect.forkChild);
  yield* Deferred.await(heldDuringStop);
  const stopping = runtime.stop();
  const interrupting = yield* Fiber.interrupt(admitted).pipe(Effect.forkChild);
  const drainingEvents = [...callerEvents, "drain:bob", "finalizing:bob"];
  yield* Effect.gen(function* () {
    const leaseDuringStop = yield* Deferred.await(finalizerEntered);
    assert.equal(runtime.finalization().state, "draining");
    assert(leaseDuringStop.open);
    assert.deepEqual(events, drainingEvents);
  }).pipe(Effect.ensuring(Deferred.succeed(releaseFinalizer, undefined)));
  yield* Fiber.join(interrupting);
  yield* Effect.promise(() => stopping);
  yield* Effect.promise(() => runtime.stop());
  assert.equal(runtime.finalization().state, "settled");
  assert.deepEqual(lifecycle, runtimeReleased);
  const afterStop = yield* Effect.exit(
    bob.callTool({ tool, arguments: { mode: "probe" }, schema: output })
  );
  assert(Exit.isFailure(afterStop));
  assert.deepEqual(events, [...drainingEvents, "finalized:bob"]);
}).pipe(Effect.provide(FetchHttpClient.layer));

function runStdio(actor: string) {
  return Effect.gen(function* () {
    const { events, lifecycle, start } = yield* makeFixture(() => actor, {
      log: (message) => Effect.log(message),
    });
    const closed = Promise.withResolvers<void>();
    const runtime = yield* start({
      kind: "stdio",
      stdio: NodeStdio.layer,
      onStdinEnd: "interrupt",
      onClose: closed.resolve,
    });
    assert.deepEqual(lifecycle, runtimeReady);
    yield* Effect.promise(() => closed.promise);
    yield* Effect.promise(() => runtime.stop());
    assert.deepEqual(events, [
      `read:${actor}`,
      `fail:${actor}`,
      `hold:${actor}`,
      `interrupt:${actor}`,
    ]);
    assert.deepEqual(lifecycle, runtimeReleased);
    assert.equal(runtime.finalization().state, "settled");
  });
}

const localActor = process.argv[2];
if (localActor !== undefined) {
  assert(localActor.length > 0);
  function denyNetwork(): never {
    throw new Error("The stdio fixture cannot use the HTTP listener or client.");
  }
  Object.defineProperty(Bun, "serve", { value: denyNetwork });
  Object.defineProperty(globalThis, "fetch", { value: denyNetwork });
}
const program = localActor === undefined ? runHttp : runStdio(localActor);
await Effect.runPromise(program.pipe(Effect.scoped, Effect.timeout("8 seconds")));
