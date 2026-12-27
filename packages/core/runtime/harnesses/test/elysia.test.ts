import { expect, spyOn, test } from "bun:test";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { oc } from "@orpc/contract";
import { getDynamicPathParams, openapi, populateRouterContractOpenAPIPaths } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIMatcher } from "@orpc/openapi/standard";
import { os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { RPC_DEFAULT_ALLOW_METHODS, RPCMatcher } from "@orpc/server/standard";
import { mergeHttpPath, pathToHttpPath } from "@orpc/shared";
import type { ElysiaRoutePayload } from "../../process-runtime/src/index";
import { createElysiaHarness, type ElysiaHarnessConfig } from "../elysia/index";
import { config, freePort, input } from "./fixtures/elysia-mount";

type PublicPayload = Extract<ElysiaRoutePayload, { kind: "server/api" }>;
type SocketProjection = NonNullable<PublicPayload["webSocket"]>;

function publicPayload(
  path: `/${string}`,
  method: "GET" | "POST" = "GET",
  respond: (input: unknown) => unknown = () => "public",
  routeBase: `/${string}` = "/api"
): PublicPayload {
  const required = (getDynamicPathParams(path) ?? []).map(({ parameterName }) => parameterName);
  const schema = () => ({
    type: "object",
    required,
    properties: Object.fromEntries(required.map((name) => [name, { type: "string" }])),
  });
  const params = {
    "~standard": {
      version: 1 as const,
      vendor: "fixture",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: schema, output: schema },
    },
  };
  const router = {
    operation: os
      .input(params)
      .meta(openapi({ path, method }))
      .handler(({ input }) => respond(input)),
  };
  const matcher = new OpenAPIMatcher(router);
  const handler = new OpenAPIHandler(router);
  return {
    kind: "server/api",
    routeBase,
    document: async () =>
      oc.meta(openapi.prefix(routeBase)).router(populateRouterContractOpenAPIPaths(router)),
    matches: async (method, path) => (await matcher.match(method, path, routeBase)) !== undefined,
    handle: (request) => handler.handle(request, { prefix: routeBase, context: {} }),
  };
}

function socketPayload(
  path: SocketProjection["path"],
  admit: SocketProjection["admit"] = async () => {
    throw Error("Mount validation reached socket verification");
  },
  httpPath: `/${string}` = "/page"
): PublicPayload {
  return { ...publicPayload(httpPath), webSocket: { path, admit } };
}

function socketConfig(port: number) {
  return {
    ...config(port),
    webSocket: { origin: `http://127.0.0.1:${port}`, maxInFlight: 3 },
  };
}

function socketOpened(socket: WebSocket) {
  return new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
}

function internalPayload(name: string): ElysiaRoutePayload {
  const router = { [name]: os.handler(() => "internal") };
  const matcher = new RPCMatcher(router);
  const handler = new RPCHandler(router);
  return {
    kind: "server/internal",
    routeBase: "/api",
    routes: async () =>
      RPC_DEFAULT_ALLOW_METHODS.map((method) => ({
        method,
        path: mergeHttpPath("/api", pathToHttpPath([name])),
      })),
    matches: async (method, path) => (await matcher.match(method, path, "/api")) !== undefined,
    handle: (request) => handler.handle(request, { prefix: "/api", context: {} }),
  };
}

function cohost(payloads: readonly ElysiaRoutePayload[]) {
  return {
    ...input(payloads[0]!),
    mountReadyPayloads: payloads.map((payload, index) => ({
      ...input(payload).mountReadyPayloads[0]!,
      surfacePlanId: `surface:${index}`,
      pluginOwnerId: `plugin:${index}`,
    })),
  };
}

async function mountHttp(
  mount: ReturnType<typeof input>,
  options: ElysiaHarnessConfig = config(0)
) {
  let origin: string | undefined;
  const host = await createElysiaHarness({
    ...options,
    onListening(url) {
      origin = url.origin;
    },
  }).mount(mount);
  if (!origin) {
    await host.stop();
    throw Error("Expected the bound HTTP origin.");
  }
  return { host, origin };
}

test("native cross-owner overlap refuses aliases, mixed dynamic paths and conflicting RPC ownership", async () => {
  const left = publicPayload("/files/{+left}/x/y");
  const right = publicPayload("/files/a/b/{+right}");
  const witness = "/api/files/a/b/x/y";
  expect(await left.matches("GET", witness)).toBe(true);
  expect(await right.matches("GET", witness)).toBe(true);

  for (const payloads of [
    [publicPayload("/items/{id}"), publicPayload("/items/{slug}")],
    [publicPayload("/items/{item-id}"), publicPayload("/items/{item-slug}")],
    [publicPayload("/items/{item-id}"), publicPayload("/items/42")],
    [publicPayload("/{x}/a"), publicPayload("/b/{y}")],
    [publicPayload("/files/{+rest}"), publicPayload("/files/a/b")],
    [publicPayload("/files/{+file-path}/download"), publicPayload("/files/a/b/download")],
    [publicPayload("/files/{+file-path}/download"), publicPayload("/files/{item-id}/download")],
    [left, right],
    [publicPayload("/catalog/%61/{id}"), publicPayload("/catalog/a/{slug}")],
    [publicPayload("/files/{+p}"), publicPayload("/{x}/{y}//")],
    [
      publicPayload("/items/{id}", "GET", undefined, "/api:v1"),
      publicPayload("/items/{slug}.json", "GET", undefined, "/api:v1"),
    ],
    [publicPayload("/{id}", "GET", undefined, "/api/"), publicPayload("//{slug}")],
    [publicPayload("/%62/{id}"), publicPayload("/{key}", "GET", undefined, "/api/b")],
    [publicPayload("/foo", "GET", undefined, "/api/"), publicPayload("//{slug}")],
    [publicPayload("/%62/42"), publicPayload("/{key}", "GET", undefined, "/api/b")],
    [publicPayload("/", "GET", undefined, "/api/admin/"), publicPayload("/{id}")],
    [internalPayload("read"), internalPayload("read")],
    [publicPayload("/read", "POST"), internalPayload("read")],
  ]) {
    const attempt = createElysiaHarness(config(0))
      .mount(cohost(payloads))
      .then((host) => host.stop());
    await expect(attempt).rejects.toBeInstanceOf(TypeError);
    await expect(attempt).rejects.toThrow(/Native (public|HTTP) route ownership conflicts/);
  }
});

test("a multi-segment parameter honors its trailing literal across public surfaces", async () => {
  const download = publicPayload("/files/{+file-path}/download", "GET", (input) => input);
  const list = publicPayload("/files/list", "GET", () => "list");
  const status = publicPayload("/files/{item-id}/status", "GET", (input) => input);
  const { host, origin } = await mountHttp(cohost([download, list, status]));
  try {
    const result = await fetch(`${origin}/api/files/a/b/download`);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ "file-path": "a/b" });

    const listed = await fetch(`${origin}/api/files/list`);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toBe("list");

    const details = await fetch(`${origin}/api/files/42/status`);
    expect(await details.json()).toEqual({ "item-id": "42" });
    const doc = await fetch(`${origin}/openapi.json`).then((r) => r.json());
    expect(doc).toMatchObject({
      paths: {
        "/api/files/{file-path}/download": {
          get: { parameters: [{ in: "path", name: "file-path" }] },
        },
        "/api/files/{item-id}/status": { get: { parameters: [{ in: "path", name: "item-id" }] } },
      },
    });

    expect(await download.matches("GET", "/api/files/a/b")).toBe(false);
    expect(await fetch(`${origin}/api/files/a/b`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("a catch-all with a literal suffix cohosts with an unrelated dynamic route", async () => {
  const files = publicPayload("/files/{+file-path}.json", "GET", (input) => input);
  const users = publicPayload("/users/{id}", "GET", (input) => input);
  const { host, origin } = await mountHttp(cohost([files, users]));
  try {
    const file = await fetch(`${origin}/api/files/a/b.json`);
    expect(file.status).toBe(200);
    expect(await file.json()).toEqual({ "file-path": "a/b" });

    const user = await fetch(`${origin}/api/users/42`);
    expect(user.status).toBe(200);
    expect(await user.json()).toEqual({ id: "42" });

    const encoded = await fetch(`${origin}/api/%75sers/43`);
    expect(encoded.status).toBe(200);
    expect(await encoded.json()).toEqual({ id: "43" });

    expect(await fetch(`${origin}/api/files/a/b`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("disjoint literal suffixes on single-segment parameters retain separate owners", async () => {
  const raw = publicPayload("/files/{id}raw", "GET", (input) => ({ raw: input }));
  const data = publicPayload("/files/{id}data", "GET", (input) => ({ data: input }));
  const { host, origin } = await mountHttp(cohost([raw, data]));
  try {
    const rawResult = await fetch(`${origin}/api/files/42raw`);
    expect(rawResult.status).toBe(200);
    expect(await rawResult.json()).toEqual({ raw: { id: "42" } });

    const dataResult = await fetch(`${origin}/api/files/42data`);
    expect(dataResult.status).toBe(200);
    expect(await dataResult.json()).toEqual({ data: { id: "42" } });

    expect(await fetch(`${origin}/api/files/42`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("same base, disjoint methods and literal RPC stars retain native meaning", async () => {
  const { host, origin } = await mountHttp(
    cohost([
      publicPayload("/read"),
      internalPayload("read"),
      internalPayload("*"),
      publicPayload("/literal", "POST"),
    ])
  );
  try {
    expect(await fetch(`${origin}/api/read`).then((r) => r.json())).toBe("public");
    expect(await fetch(`${origin}/api/literal`, { method: "POST" }).then((r) => r.json())).toBe(
      "public"
    );
    expect(await fetch(`${origin}/api/not-a-star`, { method: "POST" }).then((r) => r.status)).toBe(
      404
    );
  } finally {
    await host.stop();
  }
});

test("only public surfaces require a publication endpoint", async () => {
  const { publicDocument: _publication, ...options } = config(0);
  const { host, origin } = await mountHttp(input(internalPayload("read")), options);
  try {
    expect(await fetch(`${origin}/openapi.json`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
  await expect(
    createElysiaHarness(options).mount(input(publicPayload("/read")))
  ).rejects.toBeInstanceOf(TypeError);
});

test("socket intake requires a canonical origin and finite positive budgets", () => {
  const options = socketConfig(0);
  const origin = "https://public.example";
  for (const invalid of [
    { origin: "https://*.example" },
    { origin: origin + "/" },
    { origin: "null" },
    { origin: "ws://public.example" },
    { origin, maxInFlight: 0 },
    { origin, maxPayloadLength: 1.1 },
    { origin, backpressureLimit: Infinity },
  ])
    expect(() => createElysiaHarness({ ...options, webSocket: invalid })).toThrow(TypeError);
});

test("socket selection and host opt-in must be enabled together before binding", async () => {
  const occupied = Bun.serve({ ...config(0), fetch: () => new Response() });
  try {
    await expect(
      createElysiaHarness(config(occupied.port!)).mount(input(socketPayload("/live")))
    ).rejects.toThrow("WebSocket projection and host policy must be selected together.");
    await expect(
      createElysiaHarness(socketConfig(occupied.port!)).mount(input(publicPayload("/page")))
    ).rejects.toThrow("WebSocket projection and host policy must be selected together.");
  } finally {
    await occupied.stop(true);
  }
});

test("socket paths cannot shadow another socket, publication, or native HTTP route", async () => {
  const occupied = Bun.serve({ ...config(0), fetch: () => new Response() });
  const distinct = /distinct from each other and publication/;
  const claimed = /claimed by a native handler/;
  try {
    for (const [payloads, message] of [
      [[socketPayload("/live"), socketPayload("/live", undefined, "/other")], distinct],
      [[socketPayload("/openapi.json")], distinct],
      [[socketPayload("/api/files/a/b"), publicPayload("/files/{+path}")], claimed],
      [[socketPayload("/api/read"), internalPayload("read")], claimed],
    ] as const) {
      await expect(
        createElysiaHarness(socketConfig(occupied.port!)).mount(cohost(payloads))
      ).rejects.toThrow(message);
    }
  } finally {
    await occupied.stop(true);
  }
});

test("only the exact browser upgrade reaches verification, and each connection verifies again", async () => {
  const options = socketConfig(await freePort());
  const { origin, maxInFlight } = options.webSocket;
  const admissions: (string | null)[] = [];
  let opened = 0;
  const host = await createElysiaHarness(options).mount(
    cohost([
      socketPayload("/live", async (request, _signal, limit) => {
        const cookie = request.headers.get("cookie");
        admissions.push(cookie);
        expect(limit).toBe(maxInFlight);
        if (cookie === "session=error") throw Error("Verifier failed");
        if (cookie !== "session=browser")
          return new Response("sign in", { status: 401, headers: { "WWW-Authenticate": "Test" } });
        return () => {
          opened++;
          return {
            message: async () => ({ matched: true }),
            async close() {},
          };
        };
      }),
      internalPayload("read"),
    ])
  );
  const handshake = {
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
  };
  const upgrade = (path: string, headers?: Record<string, string>) =>
    fetch(origin + path, { headers: { ...handshake, ...headers } });
  try {
    expect(await fetch(origin + "/api/page").then((response) => response.json())).toBe("public");
    const alternative = await fetch(origin + "/api/page", {
      headers: { Connection: "Upgrade", Upgrade: "h2c" },
    });
    expect(alternative.status).toBe(200);
    expect(await alternative.json()).toBe("public");
    expect(await fetch(origin + "/live").then((response) => response.status)).toBe(404);
    for (const path of ["/live/", "/live?key=value", "/api/page", "/api/read"]) {
      expect((await upgrade(path, { Origin: origin })).status).toBe(404);
    }
    const untrustedHeaders: (Record<string, string> | undefined)[] = [
      undefined,
      { Origin: "https://other.example" },
      { Origin: origin, Host: "other.example", "X-Forwarded-Host": new URL(origin).host },
    ];
    for (const headers of untrustedHeaders) {
      expect((await upgrade("/live", headers)).status).toBe(403);
    }
    const malformed: Record<string, string>[] = [
      { Upgrade: "h2c" },
      { "Sec-WebSocket-Version": "12" },
      { "Sec-WebSocket-Key": "______________________==" },
    ];
    for (const wrong of malformed) {
      expect((await upgrade("/live", { Origin: origin, ...wrong })).status).toBe(400);
    }
    expect(admissions).toEqual([]);

    const refusal = await upgrade("/live", { Origin: origin });
    expect(refusal.status).toBe(401);
    expect(refusal.headers.get("WWW-Authenticate")).toBe("Test");
    expect(await refusal.text()).toBe("sign in");
    expect((await upgrade("/live", { Origin: origin, Cookie: "session=error" })).status).toBe(500);
    expect(opened).toBe(0);

    for (let connection = 0; connection < 2; connection++) {
      const socket = new WebSocket(`ws://127.0.0.1:${options.port}/live`, {
        headers: { Origin: origin, Cookie: "session=browser" },
      });
      try {
        await socketOpened(socket);
        expect(opened).toBe(connection + 1);
      } finally {
        socket.close();
      }
    }
    expect(admissions).toEqual([null, "session=error", "session=browser", "session=browser"]);
  } finally {
    await host.stop();
  }
});

test.each(["native stop", "peer close"] as const)(
  "injected %s failure still joins peer cleanup and shares the stop result",
  async (fault) => {
    const options = socketConfig(await freePort());
    const failure = Error(fault);
    const closeEntered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const nativeStopped = Promise.withResolvers<void>();
    const nativeStops: (boolean | undefined)[] = [];
    let peerCloses = 0;
    const serve = Bun.serve;
    let restoreStop: (() => void) | undefined;
    const bind = spyOn(Bun, "serve").mockImplementation((options) => {
      const server = serve(options);
      const stop = server.stop.bind(server);
      const stopSpy = spyOn(server, "stop").mockImplementation(async (force) => {
        nativeStops.push(force);
        await stop(force);
        nativeStopped.resolve();
        if (fault === "native stop") throw failure;
      });
      restoreStop = () => stopSpy.mockRestore();
      return server;
    });
    const host = await createElysiaHarness(options)
      .mount(
        input(
          socketPayload("/live", async () => () => ({
            message: async () => ({ matched: true }),
            async close() {
              peerCloses++;
              closeEntered.resolve();
              await release.promise;
              if (fault === "peer close") throw failure;
            },
          }))
        )
      )
      .finally(() => bind.mockRestore());
    const socket = new WebSocket(`ws://127.0.0.1:${options.port}/live`, {
      headers: { Origin: options.webSocket.origin },
    });
    try {
      await socketOpened(socket);
      const stopped = host.stop();
      expect(host.stop()).toBe(stopped);
      let settled = false;
      const observed = stopped
        .catch((error) => error)
        .finally(() => {
          settled = true;
        });
      await closeEntered.promise;
      await nativeStopped.promise;
      await Bun.sleep(0);
      expect(settled).toBe(false);
      release.resolve();
      expect(await observed).toBe(failure);
      expect(host.stop()).toBe(stopped);
      expect(nativeStops).toEqual([false]);
      expect(peerCloses).toBe(1);
    } finally {
      release.resolve();
      socket.close();
      await host.stop().catch(() => undefined);
      restoreStop?.();
    }
  }
);

test("concurrent mounts report their own reachable URLs through captured observers", async () => {
  async function start(path: `/${string}`) {
    const urls: URL[] = [];
    const options = {
      ...config(0),
      onListening(url: URL) {
        urls.push(url);
      },
    };
    const descriptor = createElysiaHarness(options);
    options.onListening = () => {
      throw Error("Observer changed after construction");
    };
    expect(urls).toEqual([]);
    const host = await descriptor.mount(input(publicPayload(path)));
    return { host, urls, path };
  }

  const results = await Promise.allSettled([start("/first"), start("/second")]);
  try {
    const [first, second] = results;
    if (first.status === "rejected") throw first.reason;
    if (second.status === "rejected") throw second.reason;
    for (const { urls, path } of [first.value, second.value]) {
      expect(urls).toHaveLength(1);
      const url = urls[0]!;
      expect(url).toBeInstanceOf(URL);
      expect(url.hostname).toBe("127.0.0.1");
      expect(Number(url.port)).toBeGreaterThan(0);
      expect(await fetch(new URL(`/api${path}`, url)).then((r) => r.json())).toBe("public");
    }
    const other = second.value.urls[0]!;
    expect(first.value.urls[0]!.port).not.toBe(other.port);
    await first.value.host.stop();
    expect(await fetch(new URL("/api/second", other)).then((r) => r.json())).toBe("public");
  } finally {
    for (const result of results) {
      if (result.status === "fulfilled") await result.value.host.stop();
    }
  }
});

test("a failed bind leaves the incumbent reachable and sends no notification", async () => {
  const incumbent = Bun.serve({
    ...config(0),
    id: null,
    reusePort: false,
    fetch: () => new Response("incumbent"),
  });
  const urls: URL[] = [];
  try {
    const harness = createElysiaHarness({
      ...config(incumbent.port!),
      onListening(url) {
        urls.push(url);
      },
    });
    await expect(harness.mount(input(publicPayload("/read")))).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
    expect(urls).toEqual([]);
    expect(await fetch(incumbent.url).then((r) => r.text())).toBe("incumbent");
  } finally {
    await incumbent.stop(true);
  }
});

test.each(["throw", "reject"] as const)(
  "observer %s releases the bound port before mount rejects with the original error",
  async (failure) => {
    const error = Error("Observer failed");
    let bound: URL | undefined;
    const harness = createElysiaHarness({
      ...config(0),
      onListening(url) {
        bound = url;
        if (failure === "throw") throw error;
        return Promise.reject(error);
      },
    });
    const attempt = harness.mount(input(publicPayload("/read"))).then((host) => host.stop());
    await expect(attempt).rejects.toBe(error);
    if (!bound?.port) throw Error("The observer must receive the bound port.");
    const replacement = Bun.serve({
      hostname: bound.hostname,
      port: Number(bound.port),
      id: null,
      reusePort: false,
      fetch: () => new Response(),
    });
    await replacement.stop(true);
  }
);

test("observer failure waits for graceful stop and survives a cleanup rejection", async () => {
  const serve = Bun.serve;
  const stops: (boolean | undefined)[] = [];
  const bind = spyOn(Bun, "serve").mockImplementation((options) => {
    const server = serve(options);
    const stop = server.stop.bind(server);
    spyOn(server, "stop").mockImplementation(async (force) => {
      await stop(force);
      stops.push(force);
      throw Error("Cleanup failed");
    });
    return server;
  });
  const error = Error("Observer failed");
  try {
    const harness = createElysiaHarness({
      ...config(0),
      onListening: async () => {
        throw error;
      },
    });
    await expect(harness.mount(input(publicPayload("/read")))).rejects.toBe(error);
    expect(stops).toEqual([false]);
  } finally {
    bind.mockRestore();
  }
});

test("a competing hot mount cannot replace a handler or retain process hooks", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--hot", "--no-install", "--no-env-file", join(import.meta.dir, "fixtures/elysia-hot.ts")],
    { timeout: 10_000, killSignal: "SIGKILL" }
  );
  expect(stdout.trim()).toBe("released");
}, 15_000);

test("cold factory captures config and refuses malformed host options without listening", () => {
  const options = config(0);
  const descriptor = createElysiaHarness(options);
  options.id = "changed";
  expect(descriptor.id).toBe("http");
  expect(descriptor.surfaces).toEqual(["server/api", "server/internal"]);
  expect(() => createElysiaHarness({ ...options, port: -1 })).toThrow(TypeError);
  expect(() =>
    // @ts-expect-error JavaScript callers may supply a non-function observer.
    createElysiaHarness({ ...options, onListening: true })
  ).toThrow(TypeError);
  expect(() =>
    createElysiaHarness({
      ...options,
      publicDocument: { ...options.publicDocument, path: "/{id}" },
    })
  ).toThrow(TypeError);
});

test("native public handler and native generated document agree, with original Request body", async () => {
  const router = {
    echo: os.meta(openapi({ method: "POST", path: "/echo" })).handler(({ input }) => input ?? "ok"),
  };
  const handler = new OpenAPIHandler(router);
  const matcher = new OpenAPIMatcher(router);
  const payload: ElysiaRoutePayload = {
    kind: "server/api",
    routeBase: "/public",
    handle: (request) => handler.handle(request, { prefix: "/public", context: {} }),
    document: async () =>
      oc.meta(openapi.prefix("/public")).router(populateRouterContractOpenAPIPaths(router)),
    matches: async (method, path) => (await matcher.match(method, path, "/public")) !== undefined,
  };
  const { host, origin } = await mountHttp(input(payload));
  try {
    const document = (await fetch(`${origin}/openapi.json`).then((r) => r.json())) as {
      paths: Record<string, unknown>;
    };
    expect(Object.keys(document.paths)).toEqual(["/public/echo"]);
    const response = await fetch(`${origin}/public/echo`, {
      method: "POST",
      body: JSON.stringify({ message: "body" }),
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "body" });
    expect(await host.readiness?.()).toMatchObject({ status: "passing", harnessId: "http" });
  } finally {
    await host.stop();
  }
  expect(await host.readiness?.()).toMatchObject({ status: "failing" });
});

test("stop shares native graceful drain, rejects new connections, and preserves admitted request signal", async () => {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let signal: AbortSignal | undefined;
  const payload: ElysiaRoutePayload = {
    kind: "server/internal",
    routeBase: "/internal",
    async routes() {
      return [];
    },
    async matches() {
      return false;
    },
    async handle(request) {
      signal = request.signal;
      entered.resolve();
      await gate.promise;
      return { matched: true, response: new Response("settled") };
    },
  };
  const { host, origin } = await mountHttp(input(payload));
  const first = fetch(`${origin}/internal`, {
    headers: { Connection: "close" },
  }).then((r) => r.text());
  await entered.promise;
  let stopped = false;
  const stop = host.stop();
  expect(host.stop()).toBe(stop);
  void stop.then(() => {
    stopped = true;
  });
  try {
    await Bun.sleep(25);
    expect(stopped).toBe(false);
    expect(signal?.aborted).toBe(false);
    await expect(
      fetch(`${origin}/new`, { headers: { Connection: "close" } })
    ).rejects.toBeDefined();
  } finally {
    gate.resolve();
    await first;
    await stop;
  }
  expect(stopped).toBe(true);
});

test("required readiness refuses before native bind", async () => {
  const mount = input({
    kind: "server/internal",
    routeBase: "/internal",
    async routes() {
      return [];
    },
    async matches() {
      return false;
    },
    async handle() {
      return { matched: false };
    },
  });
  await expect(
    createElysiaHarness(config(0)).mount({
      ...mount,
      requiredResources: { ready: false, resources: [] },
    })
  ).rejects.toBeInstanceOf(TypeError);
});

test("native matcher refuses a dynamic publication collision without invoking a procedure", async () => {
  let invoked = 0;
  const router = {
    read: os.meta(openapi({ method: "GET", path: "/{id}" })).handler(() => {
      invoked++;
      return "value";
    }),
  };
  const matcher = new OpenAPIMatcher(router);
  const handler = new OpenAPIHandler(router);
  const payload: ElysiaRoutePayload = {
    kind: "server/api",
    routeBase: "/",
    handle: (request) => handler.handle(request, { context: {} }),
    matches: async (method, path) => (await matcher.match(method, path, undefined)) !== undefined,
    document: async () => populateRouterContractOpenAPIPaths(router),
  };
  await expect(createElysiaHarness(config(0)).mount(input(payload))).rejects.toBeInstanceOf(
    TypeError
  );
  expect(invoked).toBe(0);
});

test("duplicate native public method/path refuses before a listening socket exists", async () => {
  const router = {
    read: os.meta(openapi({ method: "GET", path: "/same" })).handler(() => "value"),
  };
  const payload: ElysiaRoutePayload = {
    kind: "server/api",
    routeBase: "/",
    async handle() {
      throw Error("must remain cold");
    },
    async matches() {
      return false;
    },
    document: async () => populateRouterContractOpenAPIPaths(router),
  };
  const mount = input(payload);
  await expect(
    createElysiaHarness(config(0)).mount({
      ...mount,
      mountReadyPayloads: [
        ...mount.mountReadyPayloads,
        { ...mount.mountReadyPayloads[0]!, surfacePlanId: "second" },
      ],
    })
  ).rejects.toBeInstanceOf(TypeError);
});

test("client cancellation reaches the native Request signal and settles before stop", async () => {
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const { host, origin } = await mountHttp(
    input({
      kind: "server/internal",
      routeBase: "/",
      async routes() {
        return [];
      },
      async matches() {
        return false;
      },
      async handle(request) {
        request.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
        entered.resolve();
        await aborted.promise;
        return { matched: true, response: new Response("aborted") };
      },
    })
  );
  const controller = new AbortController();
  const response = fetch(`${origin}/abort`, { signal: controller.signal }).catch(() => undefined);
  await entered.promise;
  controller.abort();
  try {
    await Promise.race([
      aborted.promise,
      Bun.sleep(1000).then(() => {
        throw Error("No native request abort");
      }),
    ]);
    expect(await response).toBeUndefined();
  } finally {
    aborted.resolve();
    await host.stop();
  }
});
