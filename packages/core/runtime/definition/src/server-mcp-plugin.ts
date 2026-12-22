import type { Layer } from "effect";
import type { McpServer } from "effect/ai";

import {
  definePlugin,
  frozenProjection,
  type LanePluginInput,
  makePluginFactory,
  type PluginDefinition,
  type PluginFactory,
  type PluginInputResolver,
  type PluginServiceUses,
} from "./plugin";
import type { RuntimeResourceMap } from "./provider";
import type { ResourceRequirement } from "./resource";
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
> = LanePluginInput<TCapability, TServices, TResources> & {
  readonly register: (
    context: ServerMcpPluginContext<NoInfer<TServices>>
  ) => ServerMcpRegistrations;
};

export interface ServerMcpPluginDefinition<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
> extends PluginDefinition<"server", "server/mcp", TCapability, TServices> {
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

// Only the builder references the loader, so ordinary startup can omit its imports.
const runtimeLoaders = new WeakMap<object, typeof loadServerMcpRuntime>();

async function loadServerMcpRuntime() {
  const { middleware } = await import("effect/ai/McpServer");
  const { McpErrorBase } = await import("effect/ai/McpSchema");
  return { middleware, McpErrorBase };
}

export function readServerMcpRuntimeLoader(
  register: ServerMcpPluginDefinition["register"]
): typeof loadServerMcpRuntime {
  const loader = runtimeLoaders.get(register);
  if (!loader)
    throw new TypeError("Create the MCP registration with defineServerMcpPlugin.factory().");
  return loader;
}

function buildServerMcpPlugin<
  const TCapability extends string,
  const TServices extends PluginServiceUses,
  const TResources extends readonly ResourceRequirement[],
>(
  input: ServerMcpPluginInput<TCapability, TServices, TResources>
): ServerMcpPluginDefinition<TCapability, TServices, TResources> {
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
  runtimeLoaders.set(register, loadServerMcpRuntime);
  return Object.freeze({
    ...base,
    id,
    resourceRequirements: base.resourceRequirements as TResources,
    register,
  });
}

export interface ServerMcpPluginBuilder {
  factory(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses,
    const TResources extends readonly ResourceRequirement[] = readonly [],
  >(
    input: ServerMcpPluginInput<TCapability, TServices, TResources>
  ) => PluginFactory<void, ServerMcpPluginDefinition<TCapability, TServices, TResources>>;
  factory<TOptions>(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses = Readonly<Record<never, never>>,
    const TResources extends readonly ResourceRequirement[] = readonly [],
  >(
    input: (options: TOptions) => ServerMcpPluginInput<TCapability, TServices, TResources>
  ) => PluginFactory<TOptions, ServerMcpPluginDefinition<TCapability, TServices, TResources>>;
}

export const defineServerMcpPlugin: ServerMcpPluginBuilder = /* @__PURE__ */ Object.freeze({
  factory: () =>
    ((input: PluginInputResolver<unknown, ServerMcpPluginInput>) =>
      makePluginFactory(input, buildServerMcpPlugin)) as never,
});
