import { expect, test } from "bun:test";
import { request } from "node:http";
import { Cause, Context, Effect, Exit, Layer, Schema, Stdio } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

import { mcpHttpCaller } from "../../definition/src/server-mcp-caller";
import type { ServerMcpRegistrations } from "../../definition/src/server-mcp-plugin";
import type { McpMountPayload } from "../../process-runtime/src/mcp-payload";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import { createMcpHarness, type McpHarnessConfig } from "../mcp/index";
import type { HarnessMountInput } from "../src/harness-descriptor";

type McpMountInput = HarnessMountInput<MountReadySurfaceRuntimeRecord<McpMountPayload>>;
type HttpTransport = Extract<McpHarnessConfig["transport"], { kind: "http" }>;

const id = "mcp-host";
const hostname = "127.0.0.1";
const protocol = McpProtocol.v2026_07_28;
const origin = "https://allowed.example";

function config(transport: Partial<HttpTransport> = {}): McpHarnessConfig {
  return {
    id,
    name: "test-server",
    version: "1",
    protocols: [protocol],
    transport: {
      kind: "http",
      hostname,
      port: 0,
      path: "/mcp",
      admit: () => true,
      ...transport,
    },
  };
}

function mountInput(payload: McpMountPayload): McpMountInput {
  return {
    launchIdentity: Object.freeze({
      app: "mcp-test",
      process: "server",
      entrypoint: "main",
      deployment: "test",
      source: "mcp-test",
    }),
    roles: ["server"],
    mountReadyPayloads: [
      {
        kind: "runtime.mount-ready-surface",
        surfacePlanId: "mcp-surface",
        pluginOwnerId: "mcp-plugin",
        role: "server",
        surface: "server/mcp",
        capability: "mcp-test",
        harnessId: id,
        serviceBindings: [],
        payload,
        payloadSchemas: [],
        findings: [],
        observations: [],
      },
    ],
    processAccess: {
      appId: "mcp-test",
      processId: "server",
      entrypointId: "main",
      profileId: "test",
      roles: ["server"],
      resource() {
        throw new Error("MCP must use the mount-ready payload.");
      },
      optionalResource() {
        return undefined;
      },
    },
    requiredResources: { ready: true, resources: [] },
    reports: { report() {} },
  };
}

function nativePayload(
  registrations: ServerMcpRegistrations,
  onAbort?: () => void
): McpMountPayload {
  return {
    kind: "server/mcp",
    async serve(host, signal) {
      if (onAbort) signal.addEventListener("abort", onAbort, { once: true });
      const exit = await Effect.runPromiseExit(host(registrations), { signal });
      if (Exit.isFailure(exit) && !(signal.aborted && Cause.hasInterruptsOnly(exit.cause)))
        throw Cause.squash(exit.cause);
    },
  };
}

function discover(
  url: URL,
  headers: Record<string, string> = {},
  options: { padding?: number; signal?: AbortSignal } = {}
) {
  const method = "tools/list";
  const version = protocol.protocolVersion;
  const body =
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }) + " ".repeat(options.padding ?? 0);
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const client = request(
      url,
      {
        method: "POST",
        agent: false,
        signal: options.signal ?? AbortSignal.timeout(2500),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "mcp-protocol-version": version,
          "mcp-method": method,
          ...headers,
        },
      },
      (response) => {
        response.setEncoding("utf8");
        let body = "";
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, body }));
        response.on("error", reject);
      }
    );
    client.on("error", reject);
    client.end(body);
  });
}

test("HTTP and stdio descriptors stay cold and validate explicit transport settings", async () => {
  const reservation = Bun.serve({ hostname, port: 0, fetch: () => new Response() });
  let started = 0;
  try {
    if (!reservation.port) throw new Error("The test requires a reserved TCP port.");
    const http = createMcpHarness(config({ port: reservation.port, onListening: () => started++ }));
    const stdio = createMcpHarness({
      ...config(),
      transport: {
        kind: "stdio",
        stdio: Layer.unwrap(
          Effect.sync(() => {
            started++;
            return Stdio.layerTest({});
          })
        ),
        onClose: () => started++,
      },
    });
    for (const descriptor of [http, stdio]) {
      expect(descriptor.id).toBe(id);
      expect(descriptor.roles).toEqual(["server"]);
      expect(descriptor.surfaces).toEqual(["server/mcp"]);
    }
    expect(started).toBe(0);
    for (const transport of [
      { port: -1 },
      { path: "/mcp/*" },
      { path: "/mcp/../tools" },
      { allowedHosts: ["*"] },
      { allowedOrigins: ["*"] },
      { maxRequestBodySize: 0 },
      { maxRequestBodySize: 1.5 },
      { maxRequestBodySize: Number.POSITIVE_INFINITY },
    ] as const)
      expect(() => createMcpHarness(config(transport))).toThrow(TypeError);
  } finally {
    await reservation.stop(true);
  }
});

test("rejects unready resources and wrong, mixed, or duplicate catalogues before mounting", async () => {
  let serveCalls = 0;
  let listenerCalls = 0;
  const harness = createMcpHarness(config({ onListening: () => listenerCalls++ }));
  const mount = mountInput({
    kind: "server/mcp",
    async serve() {
      serveCalls++;
    },
  });
  const selected = mount.mountReadyPayloads[0]!;
  const foreign = { ...selected, harnessId: "another-harness" };
  await expect(
    harness.mount({ ...mount, requiredResources: { ready: false, resources: [] } })
  ).rejects.toThrow("Required resource readiness");
  await expect(
    harness.mount({
      ...mount,
      requiredResources: {
        ready: true,
        resources: [{ resource: "mcp-dependency", ready: false, findings: [] }],
      },
    })
  ).rejects.toThrow("A required resource is not ready");
  for (const mountReadyPayloads of [
    [{ ...selected, surface: "server/api" }],
    [foreign],
    [selected, foreign],
    [selected, selected],
  ]) {
    await expect(harness.mount({ ...mount, mountReadyPayloads })).rejects.toThrow(
      "exactly one selected server/mcp catalogue"
    );
  }
  expect(serveCalls).toBe(0);
  expect(listenerCalls).toBe(0);
});

test("checks the exact path, Host and Origin before admission and protects discovery", async () => {
  const listening = Promise.withResolvers<URL>();
  let admissions = 0;
  let discoveries = 0;
  const harness = createMcpHarness(
    config({
      allowedOrigins: [origin],
      maxRequestBodySize: 512,
      onListening: listening.resolve,
      admit(request) {
        admissions++;
        return request.headers.has("x-test-admission")
          ? true
          : new Response("Discovery denied", { status: 401 });
      },
    })
  );
  const host = await harness.mount(
    mountInput(
      nativePayload(
        McpServer.toolSource({
          list: Effect.sync(() => {
            discoveries++;
            return [];
          }),
          call: () => Effect.die("Unexpected tool call"),
        })
      )
    )
  );
  try {
    const url = await listening.promise;
    expect(url.pathname).toBe("/mcp");
    const admitted = { "x-test-admission": "yes" };
    expect((await discover(new URL("/mcp/", url), admitted)).status).toBe(404);
    expect((await discover(url, { ...admitted, host: "wrong.example" })).status).toBe(403);
    expect((await discover(url, { ...admitted, origin: "https://wrong.example" })).status).toBe(
      403
    );
    expect((await discover(url, admitted, { padding: 512 })).status).toBe(413);
    expect(admissions).toBe(0);
    expect(await discover(url, { origin })).toEqual({ status: 401, body: "Discovery denied" });
    expect(admissions).toBe(1);
    expect(discoveries).toBe(0);
    for (const headers of [admitted, { ...admitted, origin }]) {
      const reply = await discover(url, headers);
      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toMatchObject({ result: { tools: [] } });
    }
    expect(admissions).toBe(3);
    expect(discoveries).toBe(2);
  } finally {
    await host.stop();
  }
});

test("a protected route requires an explicit binding even when the key has a default", async () => {
  const listening = Promise.withResolvers<URL>();
  const Caller = Context.Reference<string | null>("test/mcp/caller", {
    defaultValue: () => "privileged",
  });
  const Other = Context.Service<string>("test/mcp/unrelated");
  const challenge =
    'Bearer resource_metadata="https://example.org/.well-known/oauth-protected-resource/mcp"';
  let discoveries = 0;
  const host = await createMcpHarness(
    config({
      onListening: listening.resolve,
      admit: mcpHttpCaller(Caller).admit((request) => {
        switch (request.headers.get("authorization")) {
          case "missing":
            return Context.empty();
          case "other":
            return Other.context("unrelated");
          case "null":
            return Caller.context(null);
          case "valid":
            return Caller.context("reader");
          case null:
            return new Response(null, { status: 401, headers: { "WWW-Authenticate": challenge } });
          default:
            throw new Error(`rejected ${request.headers.get("authorization")}`);
        }
      }),
    })
  ).mount(
    mountInput(
      nativePayload(
        McpServer.toolSource({
          list: Effect.sync(() => {
            discoveries++;
            return [];
          }),
          call: () => Effect.die("Unexpected tool call"),
        })
      )
    )
  );
  try {
    const url = await listening.promise;
    const refused = await fetch(url);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(challenge);
    for (const authorization of ["missing", "other", "null"]) {
      expect(await discover(url, { authorization })).toEqual({ status: 403, body: "" });
    }
    expect(await discover(url, { authorization: "sensitive" })).toEqual({ status: 500, body: "" });
    expect(discoveries).toBe(0);
    expect((await discover(url, { authorization: "valid" })).status).toBe(200);
    expect(discoveries).toBe(1);
  } finally {
    await host.stop();
  }
});

test("an unbound request cannot borrow a caller from registration or another key", async () => {
  class Caller extends Context.Service<Caller, { actor: string }>()("test/registration/Caller") {}
  class Other extends Context.Service<Other, { actor: string }>()("test/registration/Other") {}
  const granted = { actor: "reader" };
  const access = mcpHttpCaller(Caller);
  const verify = access.admit(() => Caller.context(granted));
  const unrelated = mcpHttpCaller(Other).admit(() =>
    Other.context(granted).pipe(Context.add(Caller, granted))
  );
  const listening = Promise.withResolvers<URL>();
  const tools = Toolkit.make(
    Tool.make("protected", { dependencies: [Caller], success: Schema.String })
  );
  const visible = McpServer.visibility(() => Effect.map(Caller, ({ actor }) => actor === "reader"));
  const registrations = McpServer.toolkit(tools).pipe(
    Layer.provide(visible.combine(access.middleware).layer),
    Layer.provide(tools.toLayer({ protected: () => Effect.succeed("ok") })),
    Layer.provide(Layer.succeed(Caller, granted))
  );
  const host = await createMcpHarness(
    config({
      onListening: listening.resolve,
      admit(request, signal) {
        switch (request.headers.get("authorization")) {
          case "reader":
            return verify(request, signal);
          case "other":
            return unrelated(request, signal);
          default:
            return true;
        }
      },
    })
  ).mount(mountInput(nativePayload(registrations)));
  try {
    const url = await listening.promise;
    const permitted = await discover(url, { authorization: "reader" });
    expect(JSON.parse(permitted.body)).toMatchObject({
      result: { tools: [{ name: "protected" }] },
    });
    for (const authorization of ["public", "other"]) {
      const response = await discover(url, { authorization });
      expect(JSON.parse(response.body)).toMatchObject({ error: { code: -32000 } });
    }
  } finally {
    await host.stop();
  }
});

test("a throwing listener callback releases registration and the bound port before rejecting", async () => {
  const events: string[] = [];
  let bound: URL | undefined;
  const error = new Error("Listener callback failed");
  const harness = createMcpHarness(
    config({
      onListening(url) {
        bound = url;
        throw error;
      },
    })
  );
  const registrations = Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.sync(() => events.push("registered")),
      () =>
        Effect.sync(() => {
          events.push("released");
        })
    )
  );
  await expect(harness.mount(mountInput(nativePayload(registrations)))).rejects.toBe(error);
  expect(events).toEqual(["registered", "released"]);
  if (!bound?.port) throw new Error("The callback must observe the bound TCP port.");
  const replacement = Bun.serve({
    hostname,
    port: Number(bound.port),
    fetch: () => new Response(),
  });
  await replacement.stop(true);
});

test("client cancellation and stop interrupt pending verification before dispatch", async () => {
  const listening = Promise.withResolvers<URL>();
  const pending = Promise.withResolvers<AbortSignal>();
  const second = Promise.withResolvers<AbortSignal>();
  const dispatched: string[] = [];
  const host = await createMcpHarness(
    config({
      onListening: listening.resolve,
      async admit(request, signal) {
        const ready = request.headers.has("x-disconnect") ? pending : second;
        ready.resolve(signal);
        if (!signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true })
          );
        // A late verifier cannot reopen admission.
        return true as const;
      },
    })
  ).mount(
    mountInput(
      nativePayload(
        McpServer.toolSource({
          list: Effect.sync(() => {
            dispatched.push("list");
            return [];
          }),
          call: () => Effect.die("Unexpected tool call"),
        })
      )
    )
  );
  const waitForVerifier = (posted: ReturnType<typeof discover>, ready: Promise<AbortSignal>) =>
    Promise.race([
      ready,
      posted.then(({ status }) => {
        throw new Error(`Discovery returned ${status} before the verifier started.`);
      }),
    ]);
  try {
    const url = await listening.promise;
    const client = new AbortController();
    const disconnected = discover(url, { "x-disconnect": "yes" }, { signal: client.signal });
    const signal = await waitForVerifier(disconnected, pending.promise);
    const aborted = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    client.abort();
    await expect(disconnected).rejects.toThrow();
    await aborted.promise;
    expect(signal.aborted).toBe(true);
    const late = discover(url);
    const stoppingSignal = await waitForVerifier(late, second.promise);
    expect(stoppingSignal.aborted).toBe(false);
    const stop = host.stop();
    expect((await late).status).toBe(503);
    await stop;
    expect(stoppingSignal.aborted).toBe(true);
    expect(dispatched).toEqual([]);
  } finally {
    await host.stop();
  }
});

test("stop shares one native drain and health follows the mounted listener", async () => {
  const listening = Promise.withResolvers<URL>();
  const closing = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const events: string[] = [];
  const releaseRegistration = Effect.sync(() => {
    events.push("released");
  });
  const registrations = Layer.merge(
    Layer.effectDiscard(Effect.addFinalizer(() => releaseRegistration)),
    McpServer.toolSource({
      list: Effect.promise(async () => {
        events.push("discovery entered");
        entered.resolve();
        await finish.promise;
        events.push("discovery completed");
        return [];
      }),
      call: () => Effect.die("Unexpected tool call"),
    })
  );
  const mount = mountInput(nativePayload(registrations, closing.resolve));
  const host = await createMcpHarness(config({ onListening: listening.resolve })).mount(mount);
  const url = await listening.promise;
  const listing = discover(url);
  try {
    const readiness = await host.readiness?.();
    const liveness = await host.liveness?.();
    expect(readiness?.launchIdentity).toBe(mount.launchIdentity);
    expect(liveness?.launchIdentity).toBe(mount.launchIdentity);
    expect(readiness).toMatchObject({ harnessId: id, kind: "readiness", status: "passing" });
    expect(liveness).toMatchObject({ harnessId: id, kind: "liveness", status: "passing" });
    await Promise.race([
      entered.promise,
      listing.then(({ status }) => {
        throw new Error(`Discovery returned ${status} before entering the hold.`);
      }),
    ]);

    const stopping = host.stop();
    expect(host.stop()).toBe(stopping);
    await closing.promise;
    expect((await host.readiness?.())?.status).toBe("failing");
    expect((await host.liveness?.())?.status).toBe("failing");
    expect(events).toEqual(["discovery entered"]);
    finish.resolve();
    const reply = await listing;
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({ result: { tools: [] } });
    await stopping;
    expect(events).toEqual(["discovery entered", "discovery completed", "released"]);
    expect(host.stop()).toBe(stopping);
    await expect(discover(url)).rejects.toThrow();
  } finally {
    finish.resolve();
    await host.stop();
    await listing.catch(() => {});
  }
});

type HandlerTransport = Extract<McpHarnessConfig["transport"], { kind: "http-handler" }>;
type Route = Parameters<HandlerTransport["attach"]>[0];

function attached(attach: HandlerTransport["attach"], options: Partial<HandlerTransport> = {}) {
  return createMcpHarness({
    ...config(),
    transport: { kind: "http-handler", path: "/mcp", attach, ...options },
  });
}

test("an attached route checks intake and cannot outlive its own registration", async () => {
  const registered: Route[] = [];
  const removed: Route[] = [];
  const attach: HandlerTransport["attach"] = (route) => {
    registered.push(route);
    return () => {
      removed.push(route);
    };
  };
  expect(() => attached(attach, { path: "/mcp/*" })).toThrow(TypeError);
  expect(() => attached(attach, { allowedOrigins: ["*"] })).toThrow(TypeError);
  const origins = [origin];
  const harness = attached(attach, { allowedOrigins: origins });
  origins.length = 0;
  expect(registered).toHaveLength(0);
  const current = () => new Request("https://host.example/mcp", { headers: { origin } });
  const seen: Request[] = [];
  const policy = {
    admit(request: Request) {
      seen.push(request);
      return true as const;
    },
  };
  const mount = () => harness.mount(mountInput(nativePayload(Layer.empty)));
  const first = await mount();
  const original = registered[0]!;
  try {
    expect(original.path).toBe("/mcp");
    expect(
      (await original.handle(new Request("https://host.example/mcp/else"), policy)).status
    ).toBe(404);
    expect(
      (
        await original.handle(
          new Request(current(), { headers: { origin: "https://other.example" } }),
          policy
        )
      ).status
    ).toBe(403);
    // @ts-expect-error Every dispatch needs its own explicit decision.
    expect((await original.handle(current())).status).toBe(403);
    expect(seen).toEqual([]);
    const denial = new Response("sign in", { status: 401 });
    expect(await original.handle(current(), { admit: () => denial })).toBe(denial);
    expect(await denial.text()).toBe("sign in");
    const admitted = current();
    // GET is a native 405, still subject to the application check.
    const result = await original.handle(admitted, policy);
    expect(result.status).toBe(405);
    await result.body?.cancel();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(admitted);
  } finally {
    const stop = first.stop();
    expect(first.stop()).toBe(stop);
    await stop;
  }
  const replacement = await mount();
  try {
    expect(removed).toEqual([original]);
    expect((await original.handle(current(), policy)).status).toBe(503);
    expect(seen).toHaveLength(1);
    const result = await registered[1]!.handle(current(), policy);
    expect(result.status).toBe(405);
    await result.body?.cancel();
    expect(seen).toHaveLength(2);
  } finally {
    await replacement.stop();
  }
  expect(removed).toEqual(registered);
});

test("a route conflict unwinds registrations and leaves no usable callback", async () => {
  const conflict = new Error("occupied");
  const captured = Promise.withResolvers<Route>();
  const events: string[] = [];
  const registrations = Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.sync(() => events.push("registered")),
      () =>
        Effect.sync(() => {
          events.push("released");
        })
    )
  );
  await expect(
    attached((route) => {
      captured.resolve(route);
      throw conflict;
    }).mount(mountInput(nativePayload(registrations)))
  ).rejects.toBe(conflict);
  const { handle } = await captured.promise;
  const result = await handle(new Request("https://host.example/mcp"), {
    admit() {
      throw new Error("stale handler attempted verification");
    },
  });
  expect(result.status).toBe(503);
  expect(events).toEqual(["registered", "released"]);
});

test("stop awaits verification and disposal of a late refusal before releasing registrations", async () => {
  const captured = Promise.withResolvers<Route>();
  const verification = Promise.withResolvers<AbortSignal>();
  const decision = Promise.withResolvers<Response>();
  const disposal = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const registrations = Layer.effectDiscard(
    Effect.addFinalizer(() =>
      Effect.sync(() => {
        events.push("released");
      })
    )
  );
  const host = await attached((route) => {
    captured.resolve(route);
    return () => {
      events.push("detached");
    };
  }).mount(mountInput(nativePayload(registrations)));
  const { handle } = await captured.promise;
  const pending = handle(new Request("https://host.example/mcp"), {
    admit(_, signal) {
      verification.resolve(signal);
      return decision.promise;
    },
  });
  const signal = await verification.promise;
  const stopping = host.stop();
  try {
    if (!signal.aborted)
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true })
      );
    decision.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            disposal.resolve();
            return release.promise;
          },
        }),
        { status: 403 }
      )
    );
    await disposal.promise;
    expect(events).toEqual(["detached"]);
    release.resolve();
    expect((await pending).status).toBe(503);
    await stopping;
    expect(events).toEqual(["detached", "released"]);
  } finally {
    decision.resolve(new Response(null, { status: 401 }));
    release.resolve();
    await stopping;
  }
});
