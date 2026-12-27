import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerMcpPlugin } from "@habitat-ai/sdk/plugins/server/mcp";
import { createMcpHarness } from "@habitat-ai/sdk/runtime/harnesses/mcp";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";
import { withOpenAiMcpProxy } from "@habitat-ai/sdk/testing/mcp";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

const executable = process.argv[2];
assert(executable, "Supply a verified tunnel-client executable");
const protocol = McpProtocol.v2026_07_28;
const tools = Toolkit.make(
  Tool.make("double", {
    parameters: Schema.Struct({ value: Schema.Number }),
    success: Schema.Struct({ result: Schema.Number }),
  })
);
let calls = 0;
const plugin = defineServerMcpPlugin({
  capability: "arithmetic",
  services: {},
  register: () =>
    McpServer.toolkit(tools).pipe(
      Layer.provide(
        tools.toLayer({
          double: ({ value }) =>
            Effect.sync(() => {
              calls++;
              return { result: value * 2 };
            }),
        })
      )
    ),
});
const listening = Promise.withResolvers<URL>();
const harness = createMcpHarness({
  id: "mcp",
  name: "local-proxy",
  version: "1",
  protocols: [protocol],
  transport: {
    kind: "http",
    hostname: "127.0.0.1",
    port: 0,
    path: "/mcp",
    onListening: listening.resolve,
    admit: (request) =>
      request.headers.get("authorization") === "fixture"
        ? true
        : new Response(null, { status: 401 }),
  },
});
const app = defineApp({ id: "local-proxy", plugins: [plugin] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "mcp" },
});
const entrypoint = defineEntrypoint({
  id: "http",
  app,
  process: server,
  profile: defineRuntimeProfile({ id: "local", providers: [] }),
  identity: {
    app: app.id,
    process: server.id,
    entrypoint: "http",
    deployment: "test",
    source: "proxy",
  },
});

async function check(url: URL) {
  let id = 0;
  async function send(method: string, allowed = true) {
    const call = method === "tools/call";
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": protocol.protocolVersion,
        "mcp-method": method,
        ...(call ? { "mcp-name": "double" } : {}),
        ...(allowed ? { authorization: "fixture" } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method,
        params: {
          ...(call ? { name: "double", arguments: { value: 21 } } : {}),
          _meta: {
            "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "1" },
          },
        },
      }),
    });
    if (!allowed) {
      await response.body?.cancel();
      assert.equal(response.status, 401);
      return;
    }
    assert.equal(response.status, 200);
    const reply = Schema.decodeUnknownSync(McpSchema.JsonRpcResponse)(await response.json());
    assert.equal(reply.id, id);
    assert("result" in reply);
    return reply.result;
  }

  const discovery = Schema.decodeUnknownSync(
    Schema.Struct({
      resultType: Schema.Literal("complete"),
      _meta: Schema.Struct({
        "io.modelcontextprotocol/serverInfo": Schema.Struct({ name: Schema.String }),
      }),
    })
  )(await send("server/discover"));
  assert.equal(discovery._meta["io.modelcontextprotocol/serverInfo"].name, "local-proxy");
  const listing = Schema.decodeUnknownSync(McpSchema.ListToolsResult)(await send("tools/list"));
  assert.deepEqual(
    listing.tools.map(({ name }) => name),
    ["double"]
  );
  const before = calls;
  await send("tools/call", false);
  assert.equal(calls, before);
  const result = Schema.decodeUnknownSync(McpSchema.CallToolResult)(await send("tools/call"));
  assert.deepEqual(result.structuredContent, { result: 42 });
  assert.equal(calls, before + 1);
}

const started = await startApp(entrypoint, {
  sources: { appRoot: tmpdir() },
  integrations: [{ surface: "server/mcp", harness }],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5_000 },
});
try {
  const endpoint = await listening.promise;
  await check(endpoint);
  const pid = await withOpenAiMcpProxy({ executable, endpoint }, async (remote, pid) => {
    assert.notEqual(remote.port, endpoint.port);
    await check(remote);
    return pid;
  });
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await check(endpoint);
} finally {
  await started.stop();
}
