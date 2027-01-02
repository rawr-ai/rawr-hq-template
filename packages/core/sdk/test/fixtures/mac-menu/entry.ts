import { appendFileSync, existsSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { defineApp, defineEntrypoint, defineProcessCatalog } from "@habitat-ai/sdk/app";
import { defineServerInternalPlugin } from "@habitat-ai/sdk/plugins/server";
import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";
import { macMenuResources, runMacMenu } from "@habitat-ai/sdk/runtime/harnesses/desktop";
import { createWebRpcHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { os, type RouterClient } from "@orpc/server";
import { Effect } from "effect";

const resources = macMenuResources();
const trial = new URL("../../../trial/", resources);
const mode = () => readFileSync(new URL("mode", trial), "utf8");
const record = (event: string) => appendFileSync(new URL("runtime", trial), event + "\n");
const resolving = process.argv[2] === "resolve";
// Exercise failure before SDK telemetry exists. The shell must discard all raw output.
if (mode() === "malformed") {
  writeSync(1, "private fixture text\n");
  process.exit(1);
}
const shared = mode() !== "web";
async function holdUntil(key: string) {
  for (let i = 0; i < 250 && !existsSync(new URL(key, trial)); i++) await wait(25);
}

const file = defineRuntimeResource<"board.file", number>({
  id: "board.file",
  title: "Board",
  purpose: "Keep the board open through native stop",
});
const provider = defineRuntimeProvider({
  id: mode() === "other-provider" ? "board.cloud-provider" : "board.file-provider",
  title: "Board file",
  provides: file,
  requires: [],
  build() {
    return providerFx.acquireRelease({
      acquire: Effect.gen(function* () {
        yield* Effect.log("Board mounted");
        record("acquired");
        writeFileSync(new URL("pid", trial), String(process.pid));
        return process.pid;
      }),
      release: () => Effect.sync(() => record("released")),
    });
  },
});
const board = defineWebAppPlugin.factory()({
  capability: "board",
  instance: mode() === "other-instance" ? "preview" : "home",
  resourceRequirements: [requireResource({ resource: file, reason: "Board lifetime" })],
  routes: [
    {
      id: "home",
      path: "/",
      module: async () => {
        throw new Error("Browser only");
      },
    },
  ],
})();
const internal = defineServerInternalPlugin.factory()({
  capability: "board",
  routeBase: mode() === "other-base" ? "/elsewhere" : "/rpc",
  services: {},
  internal: () => ({
    read: os.handler(() => "ready"),
    park: os.handler(async () => {
      record("entered");
      await holdUntil("finish");
      record("finished");
      return "complete";
    }),
  }),
})();
const listener = () =>
  createWebRpcHarness({
    id: mode() === "other-driver" ? "other" : "local",
    hostname: "127.0.0.1",
    port: mode() === "other-port" ? 21212 : 0,
    rpcBase: internal.routeBase,
    web: {
      plugin: board,
      directory: new URL("web/", resources),
      transformIndex: (html) => html.replace("Board", "Local board"),
    },
    onListening(url) {
      writeFileSync(new URL("address", trial), url.origin);
      record("listening");
    },
    admitHttp: () => (mode() === "deny" ? new Response(null, { status: 403 }) : true),
  });
const http = listener();
const app = defineApp({ id: "board", plugins: [board, internal] });
const { main } = defineProcessCatalog({
  main: { id: "main", roles: shared ? ["web", "server"] : ["web"] },
});
const entry = defineEntrypoint({
  id: "local",
  app,
  process: main,
  profile: defineRuntimeProfile({
    id: shared ? "shared" : "web",
    providers: [providerSelection({ resource: file, provider })],
    harnesses: [http.id],
  }),
  identity: {
    app: app.id,
    process: main.id,
    entrypoint: "local",
    deployment: "local",
    source: "board",
  },
});

await runMacMenu(
  entry,
  {
    sources: { appRoot: fileURLToPath(resources) },
    integrations: [
      { surface: "web/app", harness: http },
      ...(shared
        ? [
            {
              surface: "server/internal" as const,
              harness: mode() === "conflict" ? listener() : http,
            },
          ]
        : []),
    ],
    finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
  },
  async ({ origin }, signal) => {
    if (shared) {
      const client: RouterClient<ReturnType<typeof internal.internal>> = createORPCClient(
        new RPCLink({ origin, url: internal.routeBase })
      );
      if ((await client.read(undefined, { signal })) !== "ready") throw new Error("RPC not ready");
      record("rpc");
    }
    if (mode() === "hold") {
      record("held");
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      record("cancelled");
      signal.throwIfAborted();
    }
    if (mode() === "fail" || mode() === "fail-exit") throw new Error("App not ready");
    record(resolving ? "verified" : "checked");
  }
);

if (mode() === "fail-exit") process.exit(1);

// A valid result can reach AppKit before its one-shot helper has actually exited.
if (resolving && mode() === "late") {
  record("sent");
  await holdUntil("exit");
}
