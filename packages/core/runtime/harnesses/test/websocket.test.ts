import { expect, spyOn, test } from "bun:test";
import { type as schema } from "@orpc/contract";
import { os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/websocket";
import type { ServerWebSocket } from "bun";
import { Effect } from "effect";
import {
  lowerWebSocket,
  type WebSocketProjection,
} from "../../process-runtime/src/adapters/websocket";
import { createInvocationTracker } from "../../process-runtime/src/invocation-tracker";
import { createNativeServerRequestAssembly } from "../../process-runtime/src/server-request";
import { socketPolicy, type WebSocketPolicy, webSocketOwner } from "../elysia/websocket";
import { createOwnerStop } from "../src/native-contract";
import { freePort } from "./fixtures/elysia-mount";

type Connect = Exclude<Awaited<ReturnType<WebSocketProjection["admit"]>>, Response>;
type Withdraw = Parameters<Connect>[1];
const replaced = { code: 4001, reason: "Replaced" };
const request = JSON.stringify({ id: "1", kind: "request", json: { url: "/reply" } });

function scoped(
  hooks: Pick<Parameters<typeof lowerWebSocket>[0], "open" | "router" | "canSend">,
  admission = createInvocationTracker()
) {
  const requests = createNativeServerRequestAssembly({
    admission,
    identity: {
      app: "app",
      process: "server",
      entrypoint: "main",
      deployment: "test",
      source: "test",
    },
    surface: {
      kind: "compiled.surface-plan",
      surfacePlanId: "surface",
      pluginOwnerId: "plugin",
      role: "server",
      surface: "server/api",
      capability: "test",
      serviceBindings: [],
      resources: [],
      workflowDispatcherIds: [],
      executionDescriptorRefs: [],
      webRouteModuleRefs: [],
    },
    runSocket: Effect.runPromiseExit,
    capabilities: () => ({
      clients: {},
      resources: {
        has: () => false,
        get(): never {
          throw Error("No resources selected");
        },
      },
    }),
  });
  return lowerWebSocket(
    { path: "/live", admit: () => ({ caller: { id: "same" } }), ...hooks },
    requests
  );
}

async function listen(
  connect: Connect | WebSocketProjection,
  limits: Omit<WebSocketPolicy, "origin"> = {}
) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const route: WebSocketProjection =
    typeof connect === "function" ? { path: "/live", admit: async () => connect } : connect;
  const owner = webSocketOwner(
    new Map([[route.path, route]]),
    socketPolicy({ origin, maxInFlight: 1, ...limits }),
    () => new Response()
  );
  const opened: ServerWebSocket<Connect>[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: owner.fetch,
    websocket: {
      ...owner.websocket,
      open(socket) {
        opened.push(socket);
        return owner.websocket.open!(socket);
      },
    },
  });
  const nativeStopped = Promise.withResolvers<void>();
  return {
    origin,
    nativeStopped: nativeStopped.promise,
    server,
    async dial() {
      const client = new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: { Origin: origin } });
      const closed = new Promise<CloseEvent>((resolve) =>
        client.addEventListener("close", resolve, { once: true })
      );
      await new Promise<void>((resolve, reject) => {
        client.addEventListener("open", () => resolve(), { once: true });
        client.addEventListener("error", reject, { once: true });
      });
      const socket = opened.shift()!;
      return {
        client,
        closed,
        socket,
        drain: () => owner.websocket.drain?.(socket),
        lateClose: () => owner.websocket.close?.(socket, 1000, ""),
      };
    },
    stop: createOwnerStop(() =>
      owner.stop(() => server.stop(false).finally(nativeStopped.resolve))
    ),
  };
}

test.each(["before", "after", "one tick left", "at expiry", "past expiry"] as const)(
  "an encoded reply crosses the native send gate at most once (%s)",
  async (when) => {
    const encoding = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const dispatched = Promise.withResolvers<void>();
    let computed = 0;
    class Reply extends Blob {
      override async arrayBuffer() {
        encoding.resolve();
        await resume.promise;
        return super.arrayBuffer();
      }
    }
    const results = new Map<string, number>();
    const released: number[] = [];
    let count = 0;
    let clock = 0;
    const checks: number[] = [];
    let withdraw!: Withdraw;
    const canSend = (connection: unknown) => {
      if (connection !== 1) return true;
      checks.push(clock);
      return clock < 10;
    };
    const projection = scoped({
      ...(when === "after" ? {} : { canSend }),
      open: (peer) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (++count === 1) withdraw = peer.withdraw;
            return count;
          }),
          (id) => Effect.sync(() => released.push(id))
        ),
      router: (rpc) => ({
        reply: rpc.input(schema<string>()).handler(({ input }) => {
          results.set(input, ++computed);
          return new Reply(["result"]);
        }),
        lookup: rpc.input(schema<string>()).handler(({ input }) => results.get(input)),
      }),
    });
    let encoded = 0;
    let first = true;
    const host = await listen({
      ...projection,
      async admit(...args) {
        const connect = await projection.admit(...args);
        if (connect instanceof Response || !first) return connect;
        first = false;
        return (peer, revoke) => {
          const calls = connect(
            {
              send(data) {
                encoded++;
                return peer.send(data);
              },
            },
            revoke
          );
          return { ...calls, message: (data) => calls.message(data).finally(dispatched.resolve) };
        };
      },
    });
    const frame = (url: string) =>
      JSON.stringify({
        id: "1",
        kind: "request",
        json: { url, body: { json: "receipt" } },
      });
    async function lookup(client: WebSocket) {
      const reply = Promise.withResolvers<string>();
      client.addEventListener("message", ({ data }) => reply.resolve(data), { once: true });
      client.send(frame("/lookup"));
      expect(JSON.parse(await reply.promise)).toMatchObject({
        kind: "response",
        json: { body: { json: 1 } },
      });
    }
    try {
      const old = await host.dial();
      const sibling = await host.dial();
      const send = spyOn(old.socket, "send").mockReturnValue(-1);
      try {
        old.client.send(frame("/reply"));
        await encoding.promise;
        expect(computed).toBe(1);
        expect(send).not.toHaveBeenCalled();
        await lookup(sibling.client);
        expect(checks).toEqual([]);
        const expired = when === "at expiry" || when === "past expiry";
        clock = when === "at expiry" ? 10 : when === "past expiry" ? 11 : 9;
        if (when === "before") withdraw(replaced);
        resume.resolve();
        await dispatched.promise;
        if (when === "after" || when === "one tick left") {
          clock = 10;
          withdraw(replaced);
        }
        await old.drain();
        if (expired) expect((await old.closed).code).toBe(1008);
        else expect(await old.closed).toMatchObject(replaced);
        // Both cases got past the native encoder and reached the same send gate.
        expect(encoded).toBe(1);
        expect(send).toHaveBeenCalledTimes(when === "before" || expired ? 0 : 1);
        expect(checks).toEqual(when === "before" || when === "after" ? [] : [expired ? clock : 9]);
      } finally {
        send.mockRestore();
      }
      const replacement = await host.dial();
      withdraw(replaced);
      await old.lateClose();
      await lookup(sibling.client);
      await lookup(replacement.client);
      expect(computed).toBe(1);
    } finally {
      resume.resolve();
      await host.stop();
    }
    expect(released.sort()).toEqual([1, 2, 3]);
  }
);

test.each(["throw", "thenable", "async", "truthy", "withdraw"] as const)(
  "an uncertain or reentrant send decision discloses nothing (%s)",
  async (fault) => {
    let withdraw!: Withdraw;
    let decisions = 0;
    const host = await listen(
      scoped({
        open: (peer) =>
          Effect.sync(() => {
            withdraw = peer.withdraw;
            return {};
          }),
        canSend() {
          decisions++;
          if (fault === "throw") throw Error("private check");
          if (fault === "async")
            return Promise.reject(Error("private rejection")) as unknown as boolean;
          if (fault === "thenable") return Promise.resolve(true) as unknown as boolean;
          if (fault === "truthy") return 1 as unknown as boolean;
          withdraw(replaced);
          return true;
        },
        router: (rpc) => ({ reply: rpc.handler(() => "private") }),
      })
    );
    try {
      const { client, socket, closed } = await host.dial();
      const send = spyOn(socket, "send");
      try {
        client.send(request);
        const close = await closed;
        if (fault === "withdraw") expect(close).toMatchObject(replaced);
        else expect(close).toMatchObject({ code: 1011, reason: "" });
        expect(decisions).toBe(1);
        expect(send).not.toHaveBeenCalled();
      } finally {
        send.mockRestore();
      }
    } finally {
      await host.stop();
    }
  }
);

test("an early busy reply cannot use a connection that is still opening", async () => {
  const opening = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<void>();
  let releases = 0;
  let decisions = 0;
  const host = await listen(
    scoped({
      open: () =>
        Effect.acquireRelease(
          Effect.promise(async () => {
            opening.resolve();
            await complete.promise;
            return {};
          }),
          () =>
            Effect.sync(() => {
              releases++;
            })
        ),
      canSend() {
        decisions++;
        return true;
      },
      router: (rpc) => ({ reply: rpc.handler(() => "private") }),
    })
  );
  try {
    const { client, socket, closed } = await host.dial();
    const send = spyOn(socket, "send");
    try {
      await opening.promise;
      client.send(request);
      client.send(JSON.stringify({ id: "2", kind: "request", json: { url: "/reply" } }));
      expect((await closed).code).toBe(1008);
      expect(decisions).toBe(0);
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  } finally {
    complete.resolve();
    await host.stop();
  }
  expect(releases).toBe(1);
});

test("withdrawal during open snapshots the first close before abort listeners run", async () => {
  const details = { ...replaced };
  const host = await listen(
    scoped({
      open: ({ withdraw, signal }) =>
        Effect.sync(() => {
          signal.addEventListener("abort", () => {
            details.code = 4002;
            details.reason = "Changed";
            withdraw({ code: 4003, reason: "Nested" });
          });
          withdraw(details);
        }),
      router: () => ({}),
    })
  );
  try {
    const peer = await host.dial();
    const { code, reason } = await peer.closed;
    expect({ code, reason }).toEqual(replaced);
    expect(details.code).toBe(4002);
  } finally {
    await host.stop();
  }
});

test("shutdown interrupts a pending open and joins its late release defect", async () => {
  const admission = createInvocationTracker();
  const started = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const failure = Error("release failed");
  let calls = 0;
  const host = await listen(
    scoped(
      {
        open: () =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                releasing.resolve();
                yield* Effect.promise(() => finish.promise);
                return yield* Effect.die(failure);
              })
            );
            started.resolve();
            return yield* Effect.never;
          }),
        router: (rpc) => ({ reply: rpc.handler(() => ++calls) }),
      },
      admission
    )
  );
  try {
    const peer = await host.dial();
    await started.promise;
    // The excess call proves the first one reached the readiness wait before stop.
    const busy = Promise.withResolvers<string>();
    peer.client.addEventListener("message", ({ data }) => busy.resolve(data), { once: true });
    peer.client.send(request);
    peer.client.send(JSON.stringify({ id: "2", kind: "request", json: { url: "/reply" } }));
    expect(await busy.promise).toContain("TOO_MANY_REQUESTS");
    let drained = false;
    const drain = admission.closeAndDrain().then(() => {
      drained = true;
    });
    const stop = host.stop();
    expect(host.stop()).toBe(stop);
    await releasing.promise;
    expect((await peer.closed).code).toBe(1001);
    await host.nativeStopped;
    expect(drained).toBe(false);
    finish.resolve();
    await expect(stop).rejects.toBe(failure);
    await drain;
    expect(calls).toBe(0);
  } finally {
    finish.resolve();
    await host.stop().catch(() => {});
  }
});

test("failed native upgrade never opens a connection", async () => {
  let opens = 0;
  const host = await listen(() => {
    opens++;
    throw Error("unexpected connection");
  });
  const upgrade = spyOn(host.server, "upgrade").mockReturnValue(false);
  try {
    const response = await fetch(host.origin + "/live", {
      headers: {
        Origin: host.origin,
        Upgrade: "websocket",
        Connection: "Upgrade",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    expect(response.status).toBe(400);
    expect(upgrade).toHaveBeenCalledTimes(1);
    expect(opens).toBe(0);
  } finally {
    upgrade.mockRestore();
    await host.stop();
  }
});

test("failed open closes only its peer and shutdown joins a late open after client close", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  let opens = 0;
  let closes = 0;
  const host = await listen(() => {
    const ready = (++opens === 1 ? first : second).promise;
    return {
      ready,
      message: async () => ({ matched: true }),
      async close() {
        if (++closes === 2) closing.resolve();
      },
    };
  });
  try {
    const failed = await host.dial();
    const pending = await host.dial();
    first.reject(Error("open failed"));
    expect((await failed.closed).code).toBe(1011);
    expect(closes).toBe(1);
    expect(pending.client.readyState).toBe(WebSocket.OPEN);
    pending.client.close();
    await closing.promise;
    let stopped = false;
    const stop = host.stop().then(() => {
      stopped = true;
    });
    await pending.closed;
    await host.nativeStopped;
    await Bun.sleep(0);
    expect(stopped).toBe(false);
    second.resolve();
    await stop;
    expect(closes).toBe(2);
  } finally {
    first.resolve();
    second.resolve();
    await host.stop();
  }
});

test.each(["invalid code", "throwing reason"] as const)(
  "%s cannot bypass withdrawal or re-enter the send path during teardown",
  async (fault) => {
    let withdraw!: () => void;
    let closes = 0;
    const host = await listen((peer, revoke) => {
      withdraw = () =>
        revoke({
          code: fault === "invalid code" ? 1006 : 4001,
          get reason() {
            peer.send("reason");
            if (fault === "throwing reason") throw Error(fault);
            return "unavailable";
          },
        });
      return {
        message: async () => ({ matched: true }),
        async close() {
          closes++;
          peer.send("close");
          revoke(replaced);
        },
      };
    });
    try {
      const { socket, closed } = await host.dial();
      const send = spyOn(socket, "send");
      try {
        withdraw();
        expect(closes).toBe(1);
        expect(send).not.toHaveBeenCalled();
        expect(await closed).toMatchObject({ code: 1011, reason: "" });
      } finally {
        send.mockRestore();
      }
    } finally {
      await host.stop();
    }
  }
);

test("listener origin requires a direct literal loopback binding", () => {
  for (const bind of [undefined, "localhost", "0.0.0.0", "::", "192.0.2.1"]) {
    expect(() => socketPolicy({ origin: "listener" }, bind)).toThrow(TypeError);
  }
});

test.each([
  { hostname: "127.0.0.1", origin: "https://browser.example" },
  { hostname: "127.0.0.1", origin: "https://browser.example:8443" },
  { hostname: "127.0.0.1", origin: "listener" },
  { hostname: "::1", origin: "listener" },
])("only the exact host and origin reach upgrade admission (%j)", async ({ hostname, origin }) => {
  let admitted = 0;
  let http = 0;
  const route: WebSocketProjection = {
    path: "/live",
    async admit() {
      admitted++;
      return new Response("refused", { status: 401 });
    },
  };
  const owner = webSocketOwner(
    new Map([[route.path, route]]),
    socketPolicy({ origin }, hostname),
    () => {
      http++;
      return new Response("ordinary");
    }
  );
  const server = Bun.serve({
    hostname,
    port: 0,
    fetch: owner.fetch,
    websocket: owner.websocket,
  });
  const listenerHost = `${hostname === "::1" ? "[::1]" : hostname}:${server.port}`;
  const expected = new URL(origin === "listener" ? `http://${listenerHost}` : origin);
  const headers = {
    Host: expected.host,
    Origin: expected.origin,
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    "X-Forwarded-Host": expected.host,
    Forwarded: `host="${expected.host}"`,
  };
  const attempt = (changes: Record<string, string>, path = "/live", method = "GET") =>
    owner.fetch(
      new Request("http://" + headers.Host + path, {
        headers: { ...headers, ...changes },
        method,
      }),
      server
    );
  try {
    expect(server.port).toBeGreaterThan(0);
    expect((await attempt({ Host: "127.0.0.1:0" }))?.status).toBe(403);
    expect((await attempt({ Host: "127.0.0.1" }))?.status).toBe(403);
    expect((await attempt({ Host: "localhost:8080" }))?.status).toBe(403);
    expect((await attempt({ Host: "localhost", Origin: "http://localhost" }))?.status).toBe(403);
    expect((await attempt({ Host: "localhost" }))?.status).toBe(403);
    if (origin !== "listener") {
      expect((await attempt({ Host: listenerHost }))?.status).toBe(403);
      const wrongPort = expected.port ? expected.hostname : `${expected.hostname}:443`;
      expect((await attempt({ Host: wrongPort }))?.status).toBe(403);
    }
    expect((await attempt({ Origin: "https://other.example" }))?.status).toBe(403);
    expect((await attempt({}, "/live?x"))?.status).toBe(404);
    expect((await attempt({}, "/live", "POST"))?.status).toBe(400);
    expect((await attempt({ Upgrade: "h2c, websocket" }, "/file"))?.status).toBe(404);
    expect(admitted).toBe(0);
    expect((await attempt({}))?.status).toBe(401);
    expect(admitted).toBe(1);
    expect(http).toBe(0);
  } finally {
    await owner.stop(() => server.stop(false));
  }
});

test("reply budget defaults to the resolved request limit and rejects invalid limits", () => {
  const origin = "https://browser.example";
  expect(socketPolicy({ origin }).maxReplyBytes).toBe(1024 * 1024);
  expect(socketPolicy({ origin, maxPayloadLength: 2048 }).maxReplyBytes).toBe(2048);
  for (const maxReplyBytes of [0, -1, 1.5, 2 ** 31, NaN, Infinity]) {
    expect(() => socketPolicy({ origin, maxReplyBytes })).toThrow(TypeError);
  }
});

test("native ingress and encoded UTF-8 reply limits are independent", async () => {
  let calls = 0;
  const host = await listen(
    (peer) => ({
      async message(data) {
        calls++;
        peer.send("é".repeat(16) + String(data).trim());
        return { matched: true };
      },
      async close() {},
    }),
    { maxPayloadLength: 16, maxReplyBytes: 34 }
  );
  try {
    const live = await host.dial();
    for (const length of [1, 2]) {
      const reply = Promise.withResolvers<string>();
      live.client.addEventListener("message", (e) => reply.resolve(e.data), { once: true });
      live.client.send("a".repeat(length).padEnd(14 + length));
      expect(Buffer.byteLength(await reply.promise)).toBe(32 + length);
    }
    const large = await host.dial();
    large.client.send("a".repeat(17));
    expect((await large.closed).code).toBe(1009);
    expect(calls).toBe(2);
    const send = spyOn(live.socket, "send");
    try {
      live.client.send("aaa");
      expect((await live.closed).code).toBe(1009);
      expect(calls).toBe(3);
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  } finally {
    await host.stop();
  }
});

test.each(["drop", "throw"] as const)(
  "native send %s closes only the affected peer",
  async (fault) => {
    const handler = new RPCHandler({ reply: os.handler(() => "ok") });
    const host = await listen((peer) => ({
      message: (data) => handler.message(peer, data),
      close: () => handler.close(peer),
    }));
    try {
      const failed = await host.dial();
      const sibling = await host.dial();
      const send = spyOn(failed.socket, "send").mockImplementation(() => {
        if (fault === "throw") throw Error("native send");
        return 0;
      });
      try {
        failed.client.send(request);
        expect((await failed.closed).code).toBe(1011);
        expect(send).toHaveBeenCalledTimes(1);
        const reply = Promise.withResolvers<string>();
        sibling.client.addEventListener("message", ({ data }) => reply.resolve(data), {
          once: true,
        });
        sibling.client.send(request);
        expect(await reply.promise).toContain('"ok"');
      } finally {
        send.mockRestore();
      }
    } finally {
      await host.stop();
    }
  }
);
