import type { McpErrorBase } from "effect/ai/McpSchema";
import type { middleware } from "effect/ai/McpServer";
import type { ServerMcpRegistrations } from "./server-mcp-plugin";

type Registration = (context: never) => ServerMcpRegistrations;
type McpRuntime = {
  readonly middleware: typeof middleware;
  readonly McpErrorBase: typeof McpErrorBase;
};

// Derivation reads this map even in applications that never import the MCP builder.
const runtimes = new WeakMap<Registration, McpRuntime>();

export function bindServerMcpRuntime(register: Registration, runtime: McpRuntime): void {
  runtimes.set(register, runtime);
}

export function readServerMcpRuntime(register: Registration): McpRuntime {
  const runtime = runtimes.get(register);
  if (!runtime) throw new TypeError("Create the MCP registration with defineServerMcpPlugin().");
  return runtime;
}
