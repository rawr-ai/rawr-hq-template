import type {
  PluginDefinition,
  RuntimeServerWebSocket,
  ServerApiPluginDefinition,
  ServerInternalPluginDefinition,
} from "../../definition/src/plugin";
import type { ServerMcpPluginDefinition } from "../../definition/src/server-mcp-plugin";
import { readServerMcpRuntime } from "../../definition/src/server-mcp-runtime";
import type { NormalizedAuthoringGraph } from "./normalized-authoring-graph";

export interface RuntimeServerMcpSource {
  readonly kind: "server/mcp";
  readonly register: ServerMcpPluginDefinition["register"];
}

/** Native factories are cold references beside the existing selected surface identity. */
export type RuntimeServerSource =
  | {
      readonly kind: "server/api";
      readonly routeBase: `/${string}`;
      readonly createRouter: ServerApiPluginDefinition["api"];
      readonly webSocket?: RuntimeServerWebSocket;
    }
  | {
      readonly kind: "server/internal";
      readonly routeBase: `/${string}`;
      readonly createRouter: ServerInternalPluginDefinition["internal"];
      readonly errorStatuses?: ServerInternalPluginDefinition["errorStatuses"];
    }
  | RuntimeServerMcpSource;

const mcpSelections = new WeakMap<
  RuntimeServerMcpSource,
  {
    readonly graph: NormalizedAuthoringGraph;
    readonly id: string;
    readonly runtime: ReturnType<typeof readServerMcpRuntime>;
  }
>();

export function isSelectedServerMcpSource(
  source: RuntimeServerMcpSource,
  graph: NormalizedAuthoringGraph,
  id: string
): boolean {
  const selection = mcpSelections.get(source);
  return selection?.graph === graph && selection.id === id;
}

export function readSelectedServerMcpRuntime(source: RuntimeServerMcpSource) {
  const selection = mcpSelections.get(source);
  if (selection === undefined)
    throw new TypeError("Server MCP runtime requires its selected source.");
  return selection.runtime;
}

export function readServerSource(
  plugin: PluginDefinition,
  graph: NormalizedAuthoringGraph,
  id: string
): RuntimeServerSource | undefined {
  if (plugin.surface === "server/mcp") {
    const register = "register" in plugin ? plugin.register : undefined;
    if (plugin.role !== "server" || typeof register !== "function")
      throw new TypeError("Server MCP source requires its native registration callback.");
    const source = Object.freeze({
      kind: "server/mcp",
      register: register as ServerMcpPluginDefinition["register"],
    } as const);
    const runtime = readServerMcpRuntime(source.register);
    mcpSelections.set(source, { graph, id, runtime });
    return source;
  }
  if (plugin.role !== "server") return undefined;
  if (plugin.surface === "server/api" && "api" in plugin && "routeBase" in plugin) {
    if (
      typeof plugin.api !== "function" ||
      typeof plugin.routeBase !== "string" ||
      !plugin.routeBase.startsWith("/")
    )
      throw new TypeError("Server API source requires its native factory and route base.");
    const source = plugin as ServerApiPluginDefinition & {
      readonly webSocket?: RuntimeServerWebSocket;
    };
    return Object.freeze({
      kind: "server/api",
      routeBase: source.routeBase,
      createRouter: source.api,
      ...(source.webSocket === undefined ? {} : { webSocket: source.webSocket }),
    });
  }
  if (plugin.surface === "server/internal" && "internal" in plugin && "routeBase" in plugin) {
    if (
      typeof plugin.internal !== "function" ||
      typeof plugin.routeBase !== "string" ||
      !plugin.routeBase.startsWith("/")
    )
      throw new TypeError("Server internal source requires its native factory and route base.");
    const source = plugin as ServerInternalPluginDefinition;
    return Object.freeze({
      kind: "server/internal",
      routeBase: source.routeBase,
      createRouter: source.internal,
      ...(source.errorStatuses === undefined ? {} : { errorStatuses: source.errorStatuses }),
    });
  }
  return undefined;
}
