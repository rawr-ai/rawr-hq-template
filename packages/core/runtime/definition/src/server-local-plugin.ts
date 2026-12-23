import { Effect, type Queue, type Scope } from "effect";

import { attachExecutionProjection, type EffectExecutionDescriptor } from "./execution";
import type { BoundaryTelemetry, EffectBoundaryContext } from "./execution-context";
import {
  assertNoPluginClassificationFields,
  definePlugin,
  frozenProjection,
  type LanePluginInput,
  type PluginDefinition,
  type PluginServiceUses,
} from "./plugin";
import type { RuntimeResourceMap } from "./provider";
import type { ResourceRequirement } from "./resource";
import type { ServiceClients } from "./service";

export interface ServerLocalPluginContext<TServices extends PluginServiceUses = PluginServiceUses> {
  readonly clients: ServiceClients<TServices>;
  readonly resources: RuntimeResourceMap;
  readonly execution: EffectBoundaryContext;
  readonly telemetry: BoundaryTelemetry;
}

export type ServerLocalSubscribe = (context: {
  readonly resources: RuntimeResourceMap;
}) => Effect.Effect<Queue.Dequeue<unknown, unknown>, unknown, Scope.Scope>;

export type ServerLocalPluginInput<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TResources extends readonly ResourceRequirement[] = readonly [],
  TInstance extends string = string,
> = LanePluginInput<TCapability, TServices, TResources, TInstance> & {
  readonly subscribe: ServerLocalSubscribe;
  readonly run: (
    context: ServerLocalPluginContext<NoInfer<TServices>>
  ) => Effect.Effect<unknown, unknown>;
};

export interface ServerLocalPluginDefinition<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
  TInstance extends string = string,
> extends PluginDefinition<"server", "server/local", TCapability, TServices, TInstance> {
  readonly id: `server.local.${TCapability}`;
  readonly resourceRequirements: TResources;
}

type LocalExecution = EffectExecutionDescriptor<void, void, unknown, unknown, never>;
const localExecutions = new WeakMap<PluginDefinition, (executionId: string) => LocalExecution>();

/** Declare a local trigger whose subscription and handler start only on the selected host. */
export function defineServerLocalPlugin<
  const TCapability extends string,
  const TServices extends PluginServiceUses,
  const TResources extends readonly ResourceRequirement[] = readonly [],
  const TInstance extends string = string,
>(
  input: ServerLocalPluginInput<TCapability, TServices, TResources, TInstance>
): ServerLocalPluginDefinition<TCapability, TServices, TResources, TInstance> {
  assertNoPluginClassificationFields(input);
  const { capability, instance, services, subscribe, run } = input;
  if (typeof subscribe !== "function" || typeof run !== "function")
    throw new TypeError("Server local plugin requires subscription and handler callbacks.");

  const id = `server.local.${capability}` as const;
  const base = definePlugin({
    id,
    role: "server",
    surface: "server/local",
    capability,
    ...(instance === undefined ? {} : { instance }),
    services,
    resourceRequirements: input.resourceRequirements ?? [],
    project: ({ pluginId }) => frozenProjection({ pluginId, lane: "server/local" }),
  });
  const definition = Object.freeze({
    ...base,
    id,
    resourceRequirements: base.resourceRequirements as TResources,
  });
  localExecutions.set(definition, (executionId) => {
    const descriptor: LocalExecution = {
      kind: "execution.effect",
      executionId,
      boundary: "plugin.server-local",
      policy: Object.freeze({}),
      run({ context, execution, telemetry }) {
        return Effect.suspend(() => {
          // The runtime binds these slots from this exact occurrence's plan.
          const { clients, resources } = context as Pick<
            ServerLocalPluginContext<TServices>,
            "clients" | "resources"
          >;
          const body = run({ clients, resources, execution, telemetry });
          if (!Effect.isEffect(body))
            throw new TypeError("Server local handler must return a native Effect.");
          return Effect.asVoid(body);
        });
      },
    };
    return attachExecutionProjection(descriptor, { kind: "server.local", subscribe });
  });
  return definition;
}

/** Only the exact local declaration can supply its cold operational descriptor. */
export function lowerServerLocalExecution(
  plugin: PluginDefinition,
  executionId: string
): LocalExecution {
  const lower = localExecutions.get(plugin);
  if (plugin.role !== "server" || plugin.surface !== "server/local" || lower === undefined)
    throw new TypeError("Server local execution requires its owning local plugin declaration.");
  return lower(executionId);
}
