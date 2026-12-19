import { expect, test } from "bun:test";
import { oc } from "@orpc/contract";
import { getDynamicPathParams, openapi, populateRouterContractOpenAPIPaths } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIMatcher } from "@orpc/openapi/standard";
import { os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { RPC_DEFAULT_ALLOW_METHODS, RPCMatcher } from "@orpc/server/standard";
import { mergeHttpPath, pathToHttpPath } from "@orpc/shared";
import type {
  ElysiaRoutePayload,
  MountReadySurfaceRuntimeRecord,
} from "../../process-runtime/src/index";
import { createElysiaHarness } from "../elysia/index";
import type { HarnessMountInput } from "../src/index";

function input(
  payload: ElysiaRoutePayload
): HarnessMountInput<MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>> {
  return {
    launchIdentity: {
      app: "app",
      process: "server",
      entrypoint: "main",
      deployment: "test",
      source: "test",
    },
    roles: ["server"],
    mountReadyPayloads: [
      {
        kind: "runtime.mount-ready-surface",
        surfacePlanId: "surface",
        pluginOwnerId: "plugin",
        role: "server",
        surface: payload.kind,
        capability: "test",
        harnessId: "http",
        serviceBindings: [],
        payload,
        payloadSchemas: [],
        findings: [],
        observations: [],
      },
    ],
    processAccess: {
      appId: "app",
      processId: "server",
      entrypointId: "main",
      profileId: "test",
      roles: ["server"],
      resource: () => {
        throw Error("Host cannot acquire resources");
      },
      optionalResource: () => undefined,
    },
    requiredResources: { ready: true, resources: [] },
    reports: { report() {} },
  };
}

function config(port: number) {
  return {
    id: "http",
    hostname: "127.0.0.1",
    port,
    publicDocument: { path: "/openapi.json", info: { title: "Test", version: "1" } },
  };
}

function publicPayload(
  path: `/${string}`,
  method: "GET" | "POST" = "GET",
  respond: (input: unknown) => unknown = () => "public",
  routeBase: `/${string}` = "/api"
): ElysiaRoutePayload {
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
    const attempt = createElysiaHarness(config(await freePort()))
      .mount(cohost(payloads))
      .then((host) => host.stop());
    await expect(attempt).rejects.toBeInstanceOf(TypeError);
    await expect(attempt).rejects.toThrow(/Native (public|HTTP) route ownership conflicts/);
  }
});

test("a multi-segment parameter honors its trailing literal across public surfaces", async () => {
  const port = await freePort();
  const download = publicPayload("/files/{+file-path}/download", "GET", (input) => input);
  const list = publicPayload("/files/list", "GET", () => "list");
  const status = publicPayload("/files/{item-id}/status", "GET", (input) => input);
  const host = await createElysiaHarness(config(port)).mount(cohost([download, list, status]));
  try {
    const result = await fetch(`http://127.0.0.1:${port}/api/files/a/b/download`);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ "file-path": "a/b" });

    const listed = await fetch(`http://127.0.0.1:${port}/api/files/list`);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toBe("list");

    const details = await fetch(`http://127.0.0.1:${port}/api/files/42/status`);
    expect(await details.json()).toEqual({ "item-id": "42" });
    const doc = await fetch(`http://127.0.0.1:${port}/openapi.json`).then((r) => r.json());
    expect(doc).toMatchObject({
      paths: {
        "/api/files/{file-path}/download": {
          get: { parameters: [{ in: "path", name: "file-path" }] },
        },
        "/api/files/{item-id}/status": { get: { parameters: [{ in: "path", name: "item-id" }] } },
      },
    });

    expect(await download.matches("GET", "/api/files/a/b")).toBe(false);
    expect(await fetch(`http://127.0.0.1:${port}/api/files/a/b`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("a catch-all with a literal suffix cohosts with an unrelated dynamic route", async () => {
  const port = await freePort();
  const files = publicPayload("/files/{+file-path}.json", "GET", (input) => input);
  const users = publicPayload("/users/{id}", "GET", (input) => input);
  const host = await createElysiaHarness(config(port)).mount(cohost([files, users]));
  try {
    const file = await fetch(`http://127.0.0.1:${port}/api/files/a/b.json`);
    expect(file.status).toBe(200);
    expect(await file.json()).toEqual({ "file-path": "a/b" });

    const user = await fetch(`http://127.0.0.1:${port}/api/users/42`);
    expect(user.status).toBe(200);
    expect(await user.json()).toEqual({ id: "42" });

    const encoded = await fetch(`http://127.0.0.1:${port}/api/%75sers/43`);
    expect(encoded.status).toBe(200);
    expect(await encoded.json()).toEqual({ id: "43" });

    expect(await fetch(`http://127.0.0.1:${port}/api/files/a/b`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("disjoint literal suffixes on single-segment parameters retain separate owners", async () => {
  const port = await freePort();
  const raw = publicPayload("/files/{id}raw", "GET", (input) => ({ raw: input }));
  const data = publicPayload("/files/{id}data", "GET", (input) => ({ data: input }));
  const host = await createElysiaHarness(config(port)).mount(cohost([raw, data]));
  try {
    const rawResult = await fetch(`http://127.0.0.1:${port}/api/files/42raw`);
    expect(rawResult.status).toBe(200);
    expect(await rawResult.json()).toEqual({ raw: { id: "42" } });

    const dataResult = await fetch(`http://127.0.0.1:${port}/api/files/42data`);
    expect(dataResult.status).toBe(200);
    expect(await dataResult.json()).toEqual({ data: { id: "42" } });

    expect(await fetch(`http://127.0.0.1:${port}/api/files/42`).then((r) => r.status)).toBe(404);
  } finally {
    await host.stop();
  }
});

test("same base, disjoint methods and literal RPC stars retain native meaning", async () => {
  const port = await freePort();
  const host = await createElysiaHarness(config(port)).mount(
    cohost([
      publicPayload("/read"),
      internalPayload("read"),
      internalPayload("*"),
      publicPayload("/literal", "POST"),
    ])
  );
  try {
    expect(await fetch(`http://127.0.0.1:${port}/api/read`).then((r) => r.json())).toBe("public");
    expect(
      await fetch(`http://127.0.0.1:${port}/api/literal`, { method: "POST" }).then((r) => r.json())
    ).toBe("public");
    expect(
      await fetch(`http://127.0.0.1:${port}/api/not-a-star`, { method: "POST" }).then(
        (r) => r.status
      )
    ).toBe(404);
  } finally {
    await host.stop();
  }
});

test("only public surfaces require a publication endpoint", async () => {
  const { publicDocument: _publication, ...options } = config(await freePort());
  const host = await createElysiaHarness(options).mount(input(internalPayload("read")));
  try {
    expect(await fetch(`http://127.0.0.1:${options.port}/openapi.json`).then((r) => r.status)).toBe(
      404
    );
  } finally {
    await host.stop();
  }
  await expect(
    createElysiaHarness({ ...options, port: 0 }).mount(input(publicPayload("/read")))
  ).rejects.toBeInstanceOf(TypeError);
});

async function freePort(): Promise<number> {
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port!;
  await reservation.stop(true);
  return port;
}

test("cold factory captures config and refuses malformed host options without listening", () => {
  const options = config(0);
  const descriptor = createElysiaHarness(options);
  options.id = "changed";
  expect(descriptor.id).toBe("http");
  expect(descriptor.surfaces).toEqual(["server/api", "server/internal"]);
  expect(() => createElysiaHarness({ ...options, port: -1 })).toThrow(TypeError);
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
  const port = await freePort();
  const host = await createElysiaHarness(config(port)).mount(input(payload));
  try {
    const document = (await fetch(`http://127.0.0.1:${port}/openapi.json`).then((r) =>
      r.json()
    )) as { paths: Record<string, unknown> };
    expect(Object.keys(document.paths)).toEqual(["/public/echo"]);
    const response = await fetch(`http://127.0.0.1:${port}/public/echo`, {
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
  const port = await freePort();
  const host = await createElysiaHarness(config(port)).mount(input(payload));
  const first = fetch(`http://127.0.0.1:${port}/internal`, {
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
      fetch(`http://127.0.0.1:${port}/new`, { headers: { Connection: "close" } })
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
  const port = await freePort();
  const host = await createElysiaHarness(config(port)).mount(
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
  const response = fetch(`http://127.0.0.1:${port}/abort`, { signal: controller.signal }).catch(
    () => undefined
  );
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
