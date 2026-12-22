import type {
  PluginDefinition,
  ServerApiPluginDefinition,
  ServerInternalPluginDefinition,
} from "../../definition/src/plugin";
import type { ServerMcpPluginDefinition } from "../../definition/src/server-mcp-plugin";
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
    }
  | {
      readonly kind: "server/internal";
      readonly routeBase: `/${string}`;
      readonly createRouter: ServerInternalPluginDefinition["internal"];
    }
  | RuntimeServerMcpSource;

const mcpSelections = new WeakMap<
  RuntimeServerMcpSource,
  { readonly graph: NormalizedAuthoringGraph; readonly id: string }
>();

export function isSelectedServerMcpSource(
  source: RuntimeServerMcpSource,
  graph: NormalizedAuthoringGraph,
  id: string
): boolean {
  const selection = mcpSelections.get(source);
  return selection?.graph === graph && selection.id === id;
}

export function readServerSource(
  plugin: PluginDefinition,
  graph: NormalizedAuthoringGraph,
  id: string
): RuntimeServerSource | undefined {
  if (plugin.surface === "server/mcp") {
    if (
      plugin.role !== "server" ||
      !("register" in plugin) ||
      typeof plugin.register !== "function"
    )
      throw new TypeError("Server MCP source requires its native registration callback.");
    const definition = plugin as ServerMcpPluginDefinition;
    const source = Object.freeze({ kind: "server/mcp", register: definition.register } as const);
    mcpSelections.set(source, { graph, id });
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
    const source = plugin as ServerApiPluginDefinition;
    return Object.freeze({
      kind: "server/api",
      routeBase: source.routeBase,
      createRouter: source.api,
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
    });
  }
  return undefined;
}
