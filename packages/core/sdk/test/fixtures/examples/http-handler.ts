import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import { McpSchema } from "effect/ai";
import { launch } from "./calendar";

// This host dispatches Web requests in memory. It already serves /health.
type Route = (request: Request) => Promise<Response>;
const routes = new Map<string, Route>();
routes.set("/health", async () => new Response("ok"));

async function dispatch(request: Request) {
  const route = routes.get(new URL(request.url).pathname);
  return route ? route(request) : new Response(null, { status: 404 });
}

const credential = `Bearer ${randomUUID()}`;
function admit(request: Request, signal: AbortSignal): true | Response {
  signal.throwIfAborted();
  return request.headers.get("authorization") === credential
    ? true
    : new Response(null, { status: 401 });
}

const started = await launch({
  kind: "http-handler",
  path: "/mcp",
  attach({ path, handle }) {
    if (routes.has(path)) throw new Error(`Route already in use: ${path}`);
    const route: Route = (request) => handle(request, { admit });
    routes.set(path, route);
    return () => {
      if (routes.get(path) === route) routes.delete(path);
    };
  },
});

function listTools(authorization?: string) {
  const version = "2026-07-28";
  return dispatch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": version,
        "mcp-method": "tools/list",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    })
  );
}

try {
  console.log((await listTools()).status.toString());
  const listed = await listTools(credential);
  const reply = Schema.decodeUnknownSync(McpSchema.JsonRpcResponse)(await listed.json());
  if (!("result" in reply)) throw new Error("Discovery failed");
  const { tools } = Schema.decodeUnknownSync(McpSchema.ListToolsResult)(reply.result);
  console.log(tools.map((tool) => tool.name).join(", "));
} finally {
  await started.stop();
}
console.log((await listTools(credential)).status.toString());
const health = await dispatch(new Request("http://localhost/health"));
console.log(await health.text());
