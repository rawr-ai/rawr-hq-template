import { launch } from "./calendar";

const token = process.env.MCP_LOCAL_TOKEN;
if (!token?.trim()) throw new Error("Set MCP_LOCAL_TOKEN before starting.");
const closed = Promise.withResolvers<void>();
const close = () => closed.resolve();
process.on("SIGTERM", close);
process.on("SIGINT", close);
const started = await launch({
  kind: "http",
  hostname: "127.0.0.1",
  port: 0,
  path: "/mcp",
  maxRequestBodySize: 1024 * 1024,
  admit: (request) =>
    request.headers.get("authorization") === `Bearer ${token}`
      ? true
      : new Response(null, { status: 401 }),
  onListening: (url) => console.error(url.href),
});
await closed.promise;
await started.stop();
