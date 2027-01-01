import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type NativeIntegration,
  startApp,
} from "@habitat-ai/sdk/app";
import { defineServerInternalPlugin } from "@habitat-ai/sdk/plugins/server";
import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";
import { createElysiaHarness, createWebRpcHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";
import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { os, type RouterClient } from "@orpc/server";

const board = defineWebAppPlugin.factory()({
  capability: "board",
  routes: [
    {
      id: "home",
      path: "/",
      module: async () => {
        throw new Error("The listener must never load the browser module.");
      },
    },
  ],
})();
const authorization = `Bearer ${crypto.randomUUID()}`;
const read = os
  .$context<{ request: Request }>()
  .errors({ UNAUTHORIZED: {} })
  .handler(({ context, errors }) => {
    if (context.request.headers.get("authorization") !== authorization) throw errors.UNAUTHORIZED();
    return "ready";
  });
const internal = defineServerInternalPlugin.factory()({
  capability: "board",
  routeBase: "/rpc",
  services: {},
  internal: () => ({ read }),
})();

const directory = new URL("./browser/", import.meta.url);
const address = { id: "local", hostname: "127.0.0.1", port: 0 };
let endpoint: URL | undefined;
const http = createWebRpcHarness({
  ...address,
  rpcBase: internal.routeBase,
  web: {
    plugin: board,
    directory,
    navigation: ["/draft"],
    transformIndex: (html) => html.replace("Board", "Local board"),
  },
  onListening(url) {
    endpoint = url;
  },
});
if (false) {
  const server = createElysiaHarness(address);
  // @ts-expect-error The original server-only factory cannot mount a web projection.
  const invalid: NativeIntegration = { surface: "web/app", harness: server };
  void invalid;
  const web = { plugin: board, directory };
  // @ts-expect-error A shared listener must reserve its RPC namespace even in a web-only profile.
  createWebRpcHarness({ ...address, web });
  const shared = { ...address, web, rpcBase: internal.routeBase };
  const publication = { ...shared, publicDocument: false } as const;
  const upgrades = { ...shared, webSocket: { origin: "listener" } } as const;
  // @ts-expect-error Even a preconfigured object cannot select public API publication here.
  createWebRpcHarness(publication);
  // @ts-expect-error WebSocket upgrades belong to the standalone server.
  createWebRpcHarness(upgrades);
}

const app = defineApp({ id: "board", plugins: [board, internal] });
const { main } = defineProcessCatalog({ main: { id: "main", roles: ["web", "server"] } });
const entry = defineEntrypoint({
  id: "local",
  app,
  process: main,
  profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id] }),
  identity: {
    app: app.id,
    process: main.id,
    entrypoint: "local",
    deployment: "local",
    source: "board",
  },
});
const started = await startApp(entry, {
  integrations: [
    { surface: "web/app", harness: http },
    { surface: "server/internal", harness: http },
  ],
  sources: { appRoot: import.meta.dirname },
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
try {
  assert(endpoint);
  const { origin } = endpoint;
  const page = await fetch(new URL("/draft", origin), { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Local board<\/title>/);
  assert.match(await readFile(new URL("index.html", directory), "utf8"), /<title>Board<\/title>/);

  function client(
    headers: Record<string, string>
  ): RouterClient<ReturnType<typeof internal.internal>> {
    return createORPCClient(new RPCLink({ origin, url: internal.routeBase, headers }));
  }
  await assert.rejects(
    client({}).read(),
    (error) => error instanceof ORPCError && error.code === "UNAUTHORIZED"
  );
  assert.equal(await client({ authorization }).read(), "ready");
} finally {
  await started.stop();
}
console.log(
  JSON.stringify({ result: "PASS", proof: "packed SDK web and internal RPC on one listener" })
);
