import type { Layer } from "effect";
import type { McpServer } from "effect/ai";
import { McpErrorBase } from "effect/ai/McpSchema";
import { middleware } from "effect/ai/McpServer";

import {
  definePlugin,
  frozenProjection,
  type LanePluginInput,
  type PluginDefinition,
  type PluginServiceUses,
} from "./plugin";
import type { RuntimeResourceMap } from "./provider";
import type { ResourceRequirement } from "./resource";
import { bindServerMcpRuntime } from "./server-mcp-runtime";
import type { ServiceClients } from "./service";

export interface ServerMcpPluginContext<TServices extends PluginServiceUses = PluginServiceUses> {
  readonly clients: ServiceClients<TServices>;
  readonly resources: RuntimeResourceMap;
}

export type ServerMcpRegistrations = Layer.Layer<never, unknown, McpServer.McpServer>;

export type ServerMcpPluginInput<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TResources extends readonly ResourceRequirement[] = readonly [],
  TInstance extends string = string,
> = LanePluginInput<TCapability, TServices, TResources, TInstance> & {
  readonly register: (
    context: ServerMcpPluginContext<NoInfer<TServices>>
  ) => ServerMcpRegistrations;
};

export interface ServerMcpPluginDefinition<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
  TInstance extends string = string,
> extends PluginDefinition<"server", "server/mcp", TCapability, TServices, TInstance> {
  readonly id: `server.mcp.${TCapability}`;
  readonly resourceRequirements: TResources;
  readonly register: (context: ServerMcpPluginContext<TServices>) => ServerMcpRegistrations;
}

const inputFields = new Set<PropertyKey>([
  "capability",
  "instance",
  "services",
  "resourceRequirements",
  "register",
]);

const runtime = Object.freeze({ middleware, McpErrorBase });

/** Declare a cold catalogue. Its register callback runs only on the selected host. */
export function defineServerMcpPlugin<
  const TCapability extends string,
  const TServices extends PluginServiceUses,
  const TResources extends readonly ResourceRequirement[] = readonly [],
  const TInstance extends string = string,
>(
  input: ServerMcpPluginInput<TCapability, TServices, TResources, TInstance>
): ServerMcpPluginDefinition<TCapability, TServices, TResources, TInstance> {
  // Untyped callers can supply non-enumerable host controls or symbols.
  for (const field of Reflect.ownKeys(input)) {
    if (!inputFields.has(field))
      throw new TypeError(`Server MCP plugin input does not admit '${String(field)}'.`);
  }
  const { capability, instance, services, register } = input;
  if (typeof register !== "function")
    throw new TypeError("Server MCP plugin requires a native registration callback.");

  const id = `server.mcp.${capability}` as const;
  const base = definePlugin({
    id,
    role: "server",
    surface: "server/mcp",
    capability,
    ...(instance === undefined ? {} : { instance }),
    services,
    resourceRequirements: input.resourceRequirements ?? [],
    project: ({ pluginId }) => frozenProjection({ pluginId, lane: "server/mcp" }),
  });
  bindServerMcpRuntime(register, runtime);
  return Object.freeze({
    ...base,
    id,
    resourceRequirements: base.resourceRequirements as TResources,
    register,
  });
}
