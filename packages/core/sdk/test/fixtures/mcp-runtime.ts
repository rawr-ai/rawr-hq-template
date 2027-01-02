/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { NodeStdio } from "@effect/platform-node";
import { ORPCError } from "@orpc/client";
import { type as schemaType } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { implement } from "@orpc/server";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  PlatformError,
  Schema,
  Sink,
  Stdio,
  Stream,
} from "effect";
import { McpClient, McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { Type } from "typebox";

import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "../../src/app/index";
import "../../src/plugins/server/effect/index";
import { defineServerMcpPlugin, mcpHttpCaller, useService } from "../../src/plugins/server/mcp";
import { createMcpHarness, type McpHarnessConfig } from "../../src/runtime/harnesses/mcp";
import { defineRuntimeProfile, providerSelection } from "../../src/runtime/profiles/index";
import { providerFx } from "../../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../../src/runtime/resources/index";
import { RuntimeSchema } from "../../src/runtime/schema";
import {
  defineService,
  resourceDep,
  type ServiceConstructorInput,
  sealService,
} from "../../src/service/index";

class Caller extends Context.Service<Caller, { readonly actor: string }>()("fixture/mcp/Caller") {}

const httpCaller = mcpHttpCaller(Caller);
const visible = McpServer.visibility(() => Effect.map(Caller, ({ actor }) => actor !== "hidden"));

const parameters = Schema.Struct({
  mode: Schema.Literals(["hold", "probe", "fail", "read", "drain", "private"]),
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
  readonly beforeRead?: Effect.Effect<void>;
  readonly localActor?: string;
  readonly log?: (message: string) => Effect.Effect<void>;
}

function connect(
  url: URL,
  token: string,
  version: typeof protocol | typeof McpProtocol.v2025_11_25 = protocol
) {
  return Effect.gen(function* () {
    const transport = yield* McpClient.http({
      url: url.href,
      protocol: version,
      headers: { authorization: token },
    });
    return yield* McpClient.make({
      name: "fixture-client",
      version: "1",
      extensions: { skills: true },
    }).pipe(Effect.provideService(McpClient.Transport, transport));
  });
}

const makeFixture = Effect.fnUntraced(function* (options: FixtureOptions = {}) {
  const log = options.log ?? (() => Effect.void);
  const held = yield* Deferred.make<void>();
  const probing = yield* Deferred.make<void>();
  const canceled = yield* Deferred.make<void>();
  const heldDuringStop = yield* Deferred.make<void>();
  const finalizerEntered = yield* Deferred.make<FixtureLease>();
  const releaseFinalizer = yield* Deferred.make<void>();
  const events: string[] = [];
  const toolCalls: string[] = [];
  const finalizedBeforeRelease: string[] = [];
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
  const native = implement(contract).$context<
    WithEffectContext<never> & {
      deps: ServiceConstructorInput<typeof serviceDefinition>["deps"];
      invocation: { actor: string };
    }
  >();
  const router = native.router({
    inspect: native.inspect.effect(function* ({
      input: { mode },
      context: {
        invocation: { actor },
        deps,
      },
      errors,
    }) {
      assert(deps.lease.open);
      events.push(`${mode}:${actor}`);
      yield* log("MCP fixture service called");
      if (mode === "fail" || (mode === "private" && actor !== "alice"))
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
                if (!lifecycle.includes("registration-released"))
                  finalizedBeforeRelease.push(actor);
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
  const service = sealService(serviceDefinition, { view: router });
  const { localActor } = options;
  const caller =
    localActor === undefined
      ? httpCaller.middleware
      : McpServer.middleware<{ provides: Caller }>()((next) =>
          Effect.provideService(next, Caller, { actor: localActor })
        );
  type PluginOptions = { instance: "reader" | "writer" };
  const plugin = ({ instance }: PluginOptions) =>
    defineServerMcpPlugin({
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
                  toolCalls.push(input.mode);
                  if (input.mode === "read" && options.beforeRead) yield* options.beforeRead;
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
                        return Effect.fail(
                          failure.make({ code: "MISSING", message: data.message })
                        );
                      })
                    );
                }),
            };
          })
        );
        const registration = McpServer.toolkit(tools).pipe(
          Layer.provide(visible.combine(caller).layer),
          Layer.provide(handlers)
        );
        return Layer.merge(skill, registration);
      },
    });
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
    toolCalls,
    finalizedBeforeRelease,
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
        protocols: transport.kind === "stdio" ? [protocol] : [protocol, McpProtocol.v2025_11_25],
        transport,
      });
      return Effect.acquireRelease(
        Effect.tryPromise(() =>
          startApp(entrypoint, {
            sources: { appRoot: tmpdir() },
            integrations: [{ surface: "server/mcp", harness }],
            finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
          })
        ),
        (started) => Effect.promise(() => started.stop())
      );
    },
  };
});

const runtimeReady = ["acquired", "register-called", "registered"];
const runtimeReleased = [...runtimeReady, "registration-released", "provider-released"];

const runHttp = Effect.gen(function* () {
  const listening = Promise.withResolvers<URL>();
  const sessions: (string | null)[] = [];
  const reading = yield* Deferred.make<void>();
  const resumeRead = yield* Deferred.make<void>();
  const checked = new WeakSet<Request>();
  let revoked = false;
  const transport = {
    kind: "http",
    hostname: "127.0.0.1",
    port: 0,
    path: "/mcp",
    allowSessionTermination: true,
    admit: httpCaller.admit((request, signal) => {
      signal.throwIfAborted();
      assert(!checked.has(request));
      checked.add(request);
      sessions.push(request.headers.get("mcp-session-id"));
      const token = request.headers.get("authorization");
      if (token === "fixture-alice" && !revoked) return Caller.context({ actor: "alice" });
      if (token === "fixture-bob" && request.method !== "DELETE")
        return Caller.context({ actor: "bob" });
      if (token === "fixture-hidden") return Caller.context({ actor: "hidden" });
      return new Response(null, { status: 401 });
    }),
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
  } = yield* makeFixture({
    beforeRead: Deferred.succeed(reading, undefined).pipe(
      Effect.andThen(Deferred.await(resumeRead))
    ),
  });
  const { cause: refusal } = yield* Effect.flip(start(transport, "all"));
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
  assert.deepEqual(
    yield* Schema.decodeEffect(Schema.fromJsonString(failure))(block.text).pipe(Effect.orDie),
    {
      code: "MISSING",
      message: "No fixture record",
    }
  );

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
  // The 2026 transport is stateless. Exercise Effect's session-aware protocol as well.
  let credential = "fixture-alice";
  const rotating = HttpClient.mapRequest(yield* HttpClient.HttpClient, (request) =>
    HttpClientRequest.setHeader(request, "authorization", credential)
  );
  const session = yield* connect(url, credential, McpProtocol.v2025_11_25).pipe(
    Effect.provideService(HttpClient.HttpClient, rotating)
  );
  yield* session.listTools();
  const sessionId = sessions.at(-1);
  assert(sessionId);
  const before = sessions.length;
  const callPrivate = () =>
    session.callTool({
      tool,
      arguments: { mode: "private", actor: "alice" },
      schema: output,
    });
  assert.equal((yield* callPrivate()).actor, "alice");
  // Hold Alice after MCP dispatch, before she reads her caller. Bob completes on the same session.
  const read = yield* session
    .callTool({ tool, arguments: { mode: "read", actor: "bob" }, schema: output })
    .pipe(Effect.forkChild);
  yield* Deferred.await(reading);
  credential = "fixture-bob";
  const domainDenial = yield* Effect.flip(callPrivate());
  assert(domainDenial.reason._tag === "ToolError");
  yield* Deferred.succeed(resumeRead, undefined);
  assert.equal((yield* Fiber.join(read)).actor, "alice");
  credential = "fixture-hidden";
  assert.deepEqual(yield* session.listTools(), []);
  const hidden = yield* Effect.flip(callPrivate());
  assert(hidden.reason._tag === "ProtocolError");
  assert.equal(hidden.reason.code, McpSchema.INVALID_PARAMS_ERROR_CODE);
  credential = "unknown";
  const deniedCall = yield* Effect.flip(callPrivate());
  assert(deniedCall.reason._tag === "HttpError" && deniedCall.reason.status === 401);
  credential = "fixture-alice";
  revoked = true;
  const revokedList = yield* Effect.flip(session.listTools());
  assert(revokedList.reason._tag === "HttpError" && revokedList.reason.status === 401);
  const terminate = (id: string) =>
    Effect.promise(() =>
      fetch(url, {
        method: "DELETE",
        headers: {
          authorization: credential,
          "mcp-session-id": id,
          "mcp-protocol-version": McpProtocol.v2025_11_25.protocolVersion,
        },
      })
    );
  assert.equal((yield* terminate(sessionId)).status, 401);
  assert.deepEqual(sessions.slice(before), Array(8).fill(sessionId));
  revoked = false;
  assert.equal((yield* terminate("unknown-session")).status, 404);
  assert((yield* terminate(sessionId)).ok);
  const previous = [
    "fail:alice",
    "hold:alice",
    "probe:bob",
    "private:alice",
    "private:bob",
    "read:alice",
  ];
  assert.deepEqual(events, previous);
  yield* Fiber.interrupt(hold);
  assert(Exit.hasInterrupts(yield* Fiber.await(hold)));
  assert.deepEqual(yield* Fiber.join(probe), {
    actor: "bob",
    providerValue: "fixture-provider-value",
  });
  const callerEvents = [...previous, "interrupt:alice"];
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

class OtherCaller extends Context.Service<OtherCaller, { actor: string }>()("fixture/mcp/Other") {}

type Attached = Extract<McpHarnessConfig["transport"], { kind: "http-handler" }>;
const endpoint = new URL("https://fixture.example/mcp");

const attachFixture = Effect.fnUntraced(function* (options: FixtureOptions = {}) {
  const fixture = yield* makeFixture(options);
  let route: Parameters<Attached["attach"]>[0] | undefined;
  let detached = 0;
  const runtime = yield* fixture.start({
    kind: "http-handler",
    path: "/mcp",
    attach(registration) {
      assert.equal(registration.path, endpoint.pathname);
      route = registration;
      return () => {
        detached++;
      };
    },
  });
  assert(route);
  assert.deepEqual(fixture.lifecycle, runtimeReady);
  const { handle } = route;
  const unrelated = mcpHttpCaller(OtherCaller).admit(() => OtherCaller.context({ actor: "alice" }));
  // The host owns one slot for the limited caller. Other callers have independent capacity.
  let occupied = false;
  let receivedHeaders = false;
  const released = Promise.withResolvers<void>();
  const host = async (input: string | URL | Request, init?: RequestInit) => {
    const request =
      input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const actor = request.headers.get("authorization");
    assert(actor);
    const limited = actor === "limited";
    if (limited && occupied) return new Response(null, { status: 503 });
    let checks = 0;
    const dispatch = () =>
      handle(request, {
        admit(current, signal) {
          assert.equal(current, request);
          assert.equal(++checks, 1);
          signal.throwIfAborted();
          if (actor === "missing") return true;
          if (actor === "unrelated") return unrelated(current, signal);
          return httpCaller.admit(() => Caller.context({ actor }))(current, signal);
        },
      });
    if (!limited || request.headers.get("mcp-method") !== "tools/call") {
      const response = await dispatch();
      assert.equal(checks, 1);
      return response;
    }
    occupied = true;
    try {
      const response = await dispatch();
      receivedHeaders = true;
      // The waiting MCP client may already have gone away. The host still drains its response.
      const bytes = await response.bytes();
      return new Response(response.body ? bytes : null, response);
    } finally {
      occupied = false;
      fixture.events.push("slot-released");
      released.resolve();
    }
  };
  return {
    ...fixture,
    runtime,
    handle,
    detached: () => detached,
    receivedHeaders: () => receivedHeaders,
    released: released.promise,
    fetch: Object.assign(host, { preconnect: denyNetwork }),
  };
});

const attachedCallers = Effect.gen(function* () {
  const reading = yield* Deferred.make<void>();
  const resume = yield* Deferred.make<void>();
  const { runtime, events, lifecycle, toolCalls, fetch, detached } = yield* attachFixture({
    beforeRead: Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(resume))),
  });
  yield* Effect.gen(function* () {
    const alice = yield* connect(endpoint, "alice");
    const [tool] = yield* alice.listTools();
    assert.equal(tool?.name, "inspect");
    const call = (client: typeof alice, mode: "read" | "private") =>
      client.callTool({ tool, arguments: { mode, actor: "alice" }, schema: output });
    const read = yield* call(alice, "read").pipe(Effect.forkChild);
    yield* Deferred.await(reading);
    // Alice has entered the handler but has not yet read her identity.
    yield* Effect.gen(function* () {
      for (const actor of ["missing", "unrelated"]) {
        const client = yield* connect(endpoint, actor);
        for (const denied of [
          yield* Effect.flip(client.listTools()),
          yield* Effect.flip(call(client, "private")),
        ]) {
          assert(denied.reason._tag === "ProtocolError");
          assert.equal(denied.reason.code, -32000);
        }
      }
      const hidden = yield* connect(endpoint, "hidden");
      assert.deepEqual(yield* hidden.listTools(), []);
      const invisible = yield* Effect.flip(call(hidden, "private"));
      assert(invisible.reason._tag === "ProtocolError");
      assert.equal(invisible.reason.code, McpSchema.INVALID_PARAMS_ERROR_CODE);
      const writer = new McpSchema.Tool({ name: "write", inputSchema: { type: "object" } });
      const absent = yield* Effect.flip(alice.callTool({ tool: writer }));
      assert(absent.reason._tag === "ProtocolError");
      assert.equal(absent.reason.code, McpSchema.INVALID_PARAMS_ERROR_CODE);
      assert.deepEqual(toolCalls, ["read"]);
      assert.deepEqual(events, []);

      const bob = yield* connect(endpoint, "bob");
      assert.deepEqual(
        (yield* bob.listTools()).map(({ name }) => name),
        ["inspect"]
      );
      const refused = yield* Effect.flip(call(bob, "private"));
      assert(refused.reason._tag === "ToolError");
      assert.deepEqual(events, ["private:bob"]);
    }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
    assert.equal((yield* Fiber.join(read)).actor, "alice");
    assert.equal((yield* call(alice, "private")).actor, "alice");
    assert.deepEqual(events, ["private:bob", "read:alice", "private:alice"]);
  }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  yield* Effect.promise(() => runtime.stop());
  assert.equal(detached(), 1);
  assert.deepEqual(lifecycle, runtimeReleased);
});

const attachedDrain = Effect.fnUntraced(function* (cause: "disconnect" | "stop") {
  const fixture = yield* attachFixture();
  const { runtime, handle, lifecycle, events, heldDuringStop, finalizerEntered, releaseFinalizer } =
    fixture;
  yield* Effect.gen(function* () {
    const limited = yield* connect(endpoint, "limited");
    const [tool] = yield* limited.listTools();
    const pending = yield* limited
      .callTool({ tool, arguments: { mode: "drain" } })
      .pipe(Effect.forkChild);
    let stopping: Promise<void> | undefined;
    yield* Effect.gen(function* () {
      yield* Deferred.await(heldDuringStop);
      assert.equal(fixture.receivedHeaders(), false);
      if (cause === "disconnect") {
        yield* Fiber.interrupt(pending);
        assert(Exit.hasInterrupts(yield* Fiber.await(pending)));
      } else {
        stopping = runtime.stop();
      }
      const lease = yield* Deferred.await(finalizerEntered);
      if (cause === "disconnect") {
        const sibling = yield* connect(endpoint, "alice");
        const result = yield* sibling.callTool({
          tool,
          arguments: { mode: "private" },
          schema: output,
        });
        assert.equal(result.actor, "alice");
        const rival = yield* Effect.result(limited.listTools());
        assert(rival._tag === "Failure", "The host reused its slot before the service finalized");
        const { reason } = rival.failure;
        assert(reason._tag === "HttpError" && reason.status === 503);
      } else {
        assert.equal(runtime.finalization().state, "draining");
        const stale = yield* Effect.promise(() =>
          handle(new Request(endpoint.href, { method: "POST" }), {
            admit: () => assert.fail("Admission ran while stopping"),
          })
        );
        assert.equal(stale.status, 503);
      }
      assert(lease.open);
      assert.deepEqual(lifecycle, runtimeReady);
      assert(!events.includes("slot-released"));
    }).pipe(Effect.ensuring(Deferred.succeed(releaseFinalizer, undefined)));
    yield* Effect.promise(() => fixture.released);
    assert.deepEqual(events, [
      "drain:limited",
      "finalizing:limited",
      ...(cause === "disconnect" ? ["private:alice"] : []),
      "finalized:limited",
      "slot-released",
    ]);
    assert.deepEqual(fixture.finalizedBeforeRelease, ["limited"]);
    const stop = stopping;
    if (stop) {
      yield* Effect.promise(() => stop);
      assert(Exit.isFailure(yield* Fiber.await(pending)));
    } else {
      assert.equal((yield* limited.listTools())[0]?.name, "inspect");
    }
  }).pipe(Effect.provideService(FetchHttpClient.Fetch, fixture.fetch));
  yield* Effect.promise(() => runtime.stop());
  assert.equal(fixture.detached(), 1);
  assert.deepEqual(lifecycle, runtimeReleased);
  assert.equal(runtime.finalization().state, "settled");
});

const runAttached = Effect.gen(function* () {
  yield* Effect.scoped(attachedCallers);
  yield* Effect.scoped(attachedDrain("disconnect"));
  yield* Effect.scoped(attachedDrain("stop"));
}).pipe(Effect.provide(FetchHttpClient.layer));

function runStdio(actor: string) {
  return Effect.gen(function* () {
    const { events, lifecycle, start } = yield* makeFixture({
      localActor: actor,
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

function runStdioOutputFailure(actor: string) {
  return Effect.gen(function* () {
    const { lifecycle, start } = yield* makeFixture({ localActor: actor });
    const request = yield* Deferred.make<Uint8Array>();
    const closed = yield* Deferred.make<void>();
    const writeFailure = PlatformError.systemError({
      _tag: "Unknown",
      module: "Stdio",
      method: "stdout",
      description: "MCP fixture stdout write failed",
    });
    let writeAttempts = 0;
    let closeCount = 0;
    const stdio = Stdio.layerTest({
      stdin: Stream.concat(Stream.fromEffect(Deferred.await(request)), Stream.never),
      stdout: () =>
        Sink.forEach(() => {
          writeAttempts++;
          return Effect.fail(writeFailure);
        }),
    });
    const stopped = yield* Effect.exit(
      Effect.scoped(
        Effect.gen(function* () {
          yield* start({
            kind: "stdio",
            stdio,
            onClose: () => {
              closeCount++;
              Deferred.doneUnsafe(closed, Effect.void);
            },
          });
          assert.deepEqual(lifecycle, runtimeReady);

          const line = JSON.stringify({
            jsonrpc: "2.0",
            id: 49,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
                "io.modelcontextprotocol/clientInfo": {
                  name: "fixture-stdio-client",
                  version: "1",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          });
          yield* Deferred.succeed(request, new TextEncoder().encode(`${line}\n`));
          yield* Deferred.await(closed);
          // Leaving the fixture scope calls and awaits runtime.stop().
        })
      )
    );
    assert(Exit.isFailure(stopped), "MCP runtime stop should reject after stdout fails");
    assert.equal(writeAttempts, 1);
    assert.equal(closeCount, 1);
    assert.deepEqual(lifecycle, runtimeReleased);
  });
}

function denyNetwork(): never {
  throw new Error("This fixture cannot open an HTTP listener or use the network.");
}
const localActor = process.argv[2];
if (localActor !== undefined) {
  assert(localActor.length > 0);
  Object.defineProperty(Bun, "serve", { value: denyNetwork });
  Object.defineProperty(globalThis, "fetch", { value: denyNetwork });
}
const runLocal = process.argv[3] === "stdout-failure" ? runStdioOutputFailure : runStdio;
const program =
  localActor === undefined
    ? runHttp
    : localActor === "--attached"
      ? runAttached
      : runLocal(localActor);
await Effect.runPromise(program.pipe(Effect.scoped, Effect.timeout("8 seconds")));
