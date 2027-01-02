import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ORPCError, os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { RPC_DEFAULT_ALLOW_METHODS, RPCMatcher } from "@orpc/server/standard";
import { defineWebAppPlugin } from "../../definition/src/plugin";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { WebModuleRoute } from "../../process-runtime/src/adapters/web";
import {
  createElysiaHarness,
  createWebRpcHarness,
  observeWebRoot,
  type WebRpcHarnessConfig,
} from "../elysia/index";
import type { WebRecord } from "../elysia/web-rpc";
import { input } from "./fixtures/elysia-mount";

const load = async () => {
  throw Error("Browser module loaded by the server");
};
const plugin = defineWebAppPlugin.factory()({
  capability: "board",
  instance: "east",
  routes: [{ id: "home", path: "/", module: load }],
})();
const route: WebModuleRoute = {
  kind: "web.module",
  id: "home",
  path: "/",
  load,
  ref: { kind: "web.route-module-ref", routeId: "home", path: "/", ownerId: "web-owner" },
};
const address = { id: "http", hostname: "127.0.0.1", port: 0 };
const html = { accept: "text/html" };
const rpcBase = "/commands";

function rpc(name = "read", handle = (_request: Request) => "ready"): ElysiaRoutePayload {
  const router = {
    [name]: os.$context<{ request: Request }>().handler(({ context }) => handle(context.request)),
  };
  const matcher = new RPCMatcher(router);
  const handler = new RPCHandler(router);
  return {
    kind: "server/internal",
    routeBase: rpcBase,
    handle: (request) => handler.handle(request, { context: { request }, prefix: rpcBase }),
    matches: async (method, path) => (await matcher.match(method, path, rpcBase)) !== undefined,
    routes: async () =>
      RPC_DEFAULT_ALLOW_METHODS.map((method) => ({ method, path: `${rpcBase}/${name}` as const })),
  };
}

function selection(...servers: ElysiaRoutePayload[]) {
  const fixture = input(servers[0] ?? rpc());
  const web: WebRecord = {
    ...fixture.mountReadyPayloads[0]!,
    role: "web",
    surface: "web/app",
    capability: plugin.capability,
    instance: plugin.instance,
    pluginOwnerId: route.ref.ownerId,
    surfacePlanId: "board",
    payload: { kind: "web/app", routes: [route] },
  };
  const records = servers.map((payload, i) => ({
    ...input(payload).mountReadyPayloads[0]!,
    surfacePlanId: "rpc-" + i,
  }));
  return {
    ...fixture,
    roles: servers.length ? (["web", "server"] as const) : (["web"] as const),
    mountReadyPayloads: [web, ...records] as const,
  };
}

async function withBuild(run: (config: WebRpcHarnessConfig) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "web-rpc-"));
  try {
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "index.html"), "original");
    await writeFile(join(root, "assets", "app.js"), "export default 1");
    await run({
      ...address,
      rpcBase,
      web: {
        plugin,
        directory: pathToFileURL(root + "/"),
        navigation: ["/maps/draft", "/commandsx"],
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("each menu observes only its own transformed root without replacing the original listener hook", () =>
  withBuild(async (config) => {
    const bindings: string[] = [];
    const seen: string[] = [];
    const driver = createWebRpcHarness({
      ...config,
      onListening(url) {
        bindings.push(url.origin);
        url.port = "1";
      },
      web: { ...config.web, transformIndex: (page) => page + "-prepared" },
    });
    const observe = (id: string) =>
      observeWebRoot(driver, async (url, root) => {
        seen.push(id + " " + url.origin + " " + (await root.text()));
      }).driver;
    const handles = [];
    try {
      handles.push(await observe("web").mount(selection()));
      handles.push(await observe("shared").mount(selection(rpc())));
      handles.push(await driver.mount(selection()));
      expect(new Set(bindings).size).toBe(3);
      expect(seen).toEqual([
        "web " + bindings[0] + " original-prepared",
        "shared " + bindings[1] + " original-prepared",
      ]);
      const reply = await fetch(bindings[1] + rpcBase + "/read", { method: "POST" });
      expect(reply.status).toBe(200);
    } finally {
      await Promise.all(handles.map((handle) => handle.stop()));
    }
    const remote = createWebRpcHarness({ ...config, hostname: "0.0.0.0" });
    expect(() => observeWebRoot(remote, async () => {})).toThrow("127.0.0.1");
  }));

test("only the captured root occurrence can publish the build, before any listener or transform", () =>
  withBuild(async (config) => {
    let effects = 0;
    const host = createWebRpcHarness({
      ...config,
      onListening() {
        effects++;
      },
      web: {
        ...config.web,
        transformIndex(html) {
          effects++;
          return html;
        },
      },
    });
    const selected = selection(rpc());
    const web = selection().mountReadyPayloads[0]!;
    const server = input(rpc()).mountReadyPayloads[0]!;
    const routes = (...routes: WebRecord["payload"]["routes"]): WebRecord => ({
      ...web,
      payload: { kind: "web/app", routes },
    });
    for (const mountReadyPayloads of [
      [server],
      [web, web],
      [{ ...web, capability: "other" }],
      [{ ...web, instance: "west" }],
      [{ ...web, pluginOwnerId: "other" }],
      [{ ...web, surface: "server/internal" }],
      [routes()],
      [routes(route, route)],
      [routes({ ...route, load: async () => null })],
      [routes({ ...route, id: "another" })],
      [routes({ ...route, path: "/other" })],
      [routes({ ...route, ref: { ...route.ref, path: "/other" } })],
      [
        routes({
          kind: "web.effect",
          id: "home",
          path: "/",
          handle: async () => new Response(),
          ref: {
            kind: "execution.descriptor-ref",
            boundary: "plugin.web-surface",
            ownerId: "web-owner",
            executionId: "effect",
            surfaceId: "home",
          },
        }),
      ],
      [web, { ...server, payload: { ...server.payload, routeBase: "/other" as const } }],
      [web, { ...server, surface: "server/api" }],
    ]) {
      await expect(host.mount({ ...selected, mountReadyPayloads })).rejects.toBeInstanceOf(
        TypeError
      );
    }
    await expect(host.mount(selection(rpc(), rpc()))).rejects.toThrow("ownership");
    expect(effects).toBe(0);
  }));

test("claims are literal and disjoint regardless of RPC selection", () => {
  const web = { plugin, directory: new URL("file:///cold/") };
  for (const unsupported of [{ publicDocument: false }, { webSocket: { origin: "listener" } }])
    expect(() =>
      Reflect.apply(createWebRpcHarness, undefined, [{ ...address, web, rpcBase, ...unsupported }])
    ).toThrow(TypeError);
  for (const base of [
    "/",
    "/index.html",
    "/assets",
    "/assets/nested",
    "/rpc/..",
    "/r%70c",
    "/rpc?x",
    "//rpc",
  ] as const)
    expect(() => createWebRpcHarness({ ...address, web, rpcBase: base })).toThrow(TypeError);
  for (const path of [
    "/",
    "/index.html",
    "/commands",
    "/commands/help",
    "/assets",
    "/assets/missing.js",
    "/a/../commands",
    "/%63ommands",
    "/commands%2Fread",
    "/a#b",
    "/*",
  ])
    expect(() =>
      createWebRpcHarness({ ...address, rpcBase, web: { ...web, navigation: [path] } })
    ).toThrow(TypeError);
});

test("web-only and shared profiles reserve the same paths and notify once", () =>
  withBuild(async (config) => {
    const navigation = [...config.web.navigation!];
    const directory = new URL(config.web.directory);
    let origin = "",
      listens = 0,
      transforms = 0;
    const descriptor = createWebRpcHarness({
      ...config,
      web: {
        ...config.web,
        navigation,
        directory,
        transformIndex(html) {
          transforms++;
          return "local-" + html;
        },
      },
      onListening(url) {
        origin = url.origin;
        listens++;
      },
    });
    navigation.push("/late");
    directory.pathname = "/not-the-selected-build/";
    for (const records of [selection(), selection(rpc(), rpc("next"))]) {
      const native = await descriptor.mount(records);
      try {
        expect((await native.readiness!()).status).toBe("passing");
        const get = (path: string, accept = "text/html", method = "GET") =>
          fetch(origin + path, { method, headers: { accept } });
        for (const path of ["/", "/index.html", "/maps/draft?x=1", "/commandsx"]) {
          const page = await get(path, "application/json, TEXT/HTML;q=0.9");
          expect(page.status).toBe(200);
          expect(page.headers.get("cache-control")).toContain("no-store");
          expect(await page.text()).toBe("local-original");
        }
        for (const path of [
          "/commands",
          "/commands/",
          "/commands/unknown",
          "/commands/read",
          "/late",
          "/assets",
          "/assets/missing.js",
          "/maps/draft/sub",
          "/maps/draft/",
          "/%63ommands",
          "/commands%2Fread",
        ]) {
          expect((await get(path)).status).toBe(404);
        }
        for (const method of ["GET", "HEAD"]) {
          for (const accept of [
            "application/json",
            "*/*",
            "text/html;q=0",
            "text/htmlx",
            'application/json;note="a,text/html,b"',
            'application/json;note="a\\",text/html,b"',
            'text/html;note="a,b";q=0',
            'text/html;note="a;q=1;b";q=0',
            "text/html;q=1.1",
            "text/html;q=1;q=0",
          ])
            expect((await get("/maps/draft", accept, method)).status).toBe(404);
          const requested = await get(
            "/maps/draft",
            'application/json;note="a,b", text/html;note="c;q=0;d";q=0.5',
            method
          );
          expect(requested.status).toBe(200);
          expect(await requested.text()).toBe(method === "HEAD" ? "" : "local-original");
        }
        for (const path of ["/", "/maps/draft", "/assets/app.js"])
          expect((await get(path, "text/html", "POST")).status).toBe(404);
        for (const path of [
          "/",
          "/index.html?first",
          "/maps/draft?mode=authoring",
          "/assets/app.js",
        ]) {
          const body = await get(path);
          const head = await get(path, path.startsWith("/maps/") ? "text/html" : "*/*", "HEAD");
          expect(head.status).toBe(200);
          expect(head.headers.get("content-type")).toBe(body.headers.get("content-type"));
          if (path !== "/assets/app.js")
            expect(head.headers.get("cache-control")).toBe("private, no-store");
          await body.body?.cancel();
          expect(await head.text()).toBe("");
        }
        expect(await (await get("/assets/app.js")).text()).toBe("export default 1");
        for (const name of ["read", "next"])
          expect((await get(rpcBase + "/" + name, "text/html", "POST")).status).toBe(
            records.roles.length === 1 ? 404 : 200
          );
      } finally {
        await native.stop();
      }
    }
    expect([listens, transforms]).toEqual([2, 2]);
  }));

test("one admission per request, identical native dispatch and terminal refusals", () =>
  withBuild(async (config) => {
    async function capture(shared: boolean) {
      let origin = "",
        checks = 0,
        calls = 0,
        original: Request | undefined;
      const options = {
        ...config,
        onListening(url: URL) {
          origin = url.origin;
        },
        admitHttp(request: Request) {
          original = request;
          checks++;
          return request.headers.has("refuse")
            ? new Response("denied", { status: 403, headers: { "x-refusal": "terminal" } })
            : (true as const);
        },
      };
      const payload = rpc("read", (request) => {
        expect(original).toBe(request);
        expect(request.headers.get("host")).toBe(new URL(origin).host);
        expect(request.headers.get("origin")).toBe(origin);
        expect(request.headers.get("sec-fetch-site")).toBe("same-origin");
        expect(request.headers.get("authorization")).toBe("Bearer example");
        calls++;
        if (request.headers.has("reject")) throw new ORPCError("FORBIDDEN", { message: "blocked" });
        return "ready";
      });
      const host = shared
        ? await createWebRpcHarness(options).mount(selection(payload))
        : await createElysiaHarness(options).mount(input(payload));
      try {
        const results = [];
        for (const [path, method, body, deny, failure] of [
          ["/commands/read", "POST", "{}", false],
          ["/commands/read", "GET", undefined, false],
          ["/commands/missing", "POST", "{}", false],
          ["/commands/read", "POST", "{", false],
          ["/commands/read", "POST", "{}", true],
          ["/", "GET", undefined, true],
          ["/assets/app.js", "GET", undefined, true],
          ["/commands/read", "POST", "{}", false, true],
        ] as const) {
          const response = await fetch(origin + path, {
            method,
            body,
            headers: {
              ...html,
              "content-type": "application/json",
              origin,
              "sec-fetch-site": "same-origin",
              authorization: "Bearer example",
              ...(deny ? { refuse: "1" } : {}),
              ...(failure ? { reject: "1" } : {}),
            },
          });
          const bytes = await response.text();
          expect(checks).toBe(results.length + 1);
          expect(calls).toBe(failure ? 2 : 1);
          if (!results.length) expect(response.status).toBe(200);
          if (failure) {
            expect(response.status).toBe(403);
            expect(bytes).toContain("blocked");
          }
          if (deny)
            expect([response.status, bytes, response.headers.get("x-refusal")]).toEqual([
              403,
              "denied",
              "terminal",
            ]);
          results.push([response.status, response.headers.get("content-type"), bytes]);
        }
        return results;
      } finally {
        await host.stop();
      }
    }
    expect(await capture(true)).toEqual(await capture(false));
  }));

test("shared HTTP tracing covers RPC alone and binds the exact resource instance", () =>
  withBuild(async (config) => {
    let origin!: string;
    const paths: string[] = [];
    const descriptor = createWebRpcHarness(
      {
        ...config,
        httpTracing: { trustRemoteParent: false, instance: "" },
        onListening(url) {
          origin = url.origin;
        },
      },
      (_, policy) => {
        expect(policy).toEqual({ trustRemoteParent: false, instance: "" });
        return (request, dispatch) => {
          paths.push(new URL(request.url).pathname);
          return dispatch();
        };
      }
    );
    const host = await descriptor.mount(selection(rpc()));
    try {
      expect((await fetch(origin + "/", { headers: html })).status).toBe(200);
      expect((await fetch(origin + "/assets/app.js")).status).toBe(200);
      expect((await fetch(origin + "/commands/read", { method: "POST" })).status).toBe(200);
      expect(paths).toEqual(["/commands/read"]);
    } finally {
      await host.stop();
    }
  }));

test("a failed address observer rolls back the listener and preserves its error", () =>
  withBuild(async (config) => {
    const failure = Error("observer declined");
    let port = 0;
    const descriptor = createWebRpcHarness({
      ...config,
      async onListening(url) {
        port = Number(url.port);
        expect((await fetch(url)).status).toBe(200);
        throw failure;
      },
    });
    await expect(descriptor.mount(selection(rpc()))).rejects.toBe(failure);
    expect(port).toBeGreaterThan(0);
    const rebound = Bun.serve({
      ...address,
      id: null,
      port,
      reusePort: false,
      fetch: () => new Response(),
    });
    await rebound.stop(false);
  }));
