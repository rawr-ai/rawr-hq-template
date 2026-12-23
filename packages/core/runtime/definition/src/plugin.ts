import type { WithEffectContext } from "@orpc/effect";
import type { AnyRouter, Router } from "@orpc/server";

import type { AppRole } from "./app";
import type { RuntimeResourceMap } from "./provider";
import type { ResourceRequirement } from "./resource";
import type { ServiceClients, ServiceUses } from "./service";
import type { WebEffectDescriptor } from "./web";
import {
  readWorkflowDispatcherUse,
  type WorkflowDispatcherClientRequirement,
  type WorkflowDispatchers,
  type WorkflowDispatcherUses,
} from "./workflow-dispatcher-use";

export interface PluginProjectionInput {
  readonly pluginId: string;
}

export interface PluginProjection {
  readonly kind: "plugin.projection";
  readonly facts: Readonly<Record<string, unknown>>;
}

export type PluginProjectionFunction = (input: PluginProjectionInput) => PluginProjection;

export type PluginFactoryArgs<TOptions> = [TOptions] extends [void] ? [] : [options: TOptions];

export interface PluginFactory<
  TOptions = void,
  TDefinition extends PluginDefinition = PluginDefinition,
> {
  (...args: PluginFactoryArgs<TOptions>): TDefinition;
}

export interface PluginDefinition<
  TRole extends AppRole = AppRole,
  TSurface extends string = string,
  TCapability extends string = string,
  TServices extends ServiceUses = ServiceUses,
  TInstance extends string = string,
> {
  readonly kind: "plugin.definition";
  readonly id: string;
  readonly role: TRole;
  readonly surface: TSurface;
  readonly capability: TCapability;
  readonly instance?: TInstance;
  readonly services: TServices;
  readonly resourceRequirements: readonly ResourceRequirement[];
  readonly project: PluginProjectionFunction;
}

export function definePlugin<
  const TRole extends AppRole,
  const TSurface extends string,
  const TCapability extends string,
  const TServices extends ServiceUses,
  const TInstance extends string = string,
>(
  input: Omit<PluginDefinition<TRole, TSurface, TCapability, TServices, TInstance>, "kind">
): PluginDefinition<TRole, TSurface, TCapability, TServices, TInstance> {
  return Object.freeze({
    ...input,
    kind: "plugin.definition",
    services: Object.freeze({ ...input.services }) as TServices,
    resourceRequirements: Object.freeze([...input.resourceRequirements]),
  });
}

export type PluginServiceUses = ServiceUses;

/** Native request context contains only this plugin's declared capabilities. */
export type ServerPluginContext<
  TServices extends ServiceUses = ServiceUses,
  TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
> = {
  readonly request: Request;
  readonly clients: ServiceClients<TServices>;
  readonly resources: RuntimeResourceMap;
  readonly workflows: WorkflowDispatchers<TWorkflows>;
} & WithEffectContext<never>;

const forbiddenPluginClassificationFields = [
  "id",
  "kind",
  "role",
  "surface",
  "exposure",
  "visibility",
  "publication",
  "public",
  "adapter",
] as const;

export type LanePluginInput<
  TCapability extends string,
  TServices extends PluginServiceUses,
  TResources extends readonly ResourceRequirement[],
  TInstance extends string = string,
> = {
  readonly capability: TCapability;
  readonly instance?: TInstance;
  readonly services: TServices;
  readonly resourceRequirements?: TResources;
};

export type PluginInputResolver<TOptions, TInput> = TInput | ((options: TOptions) => TInput);

export function assertNoPluginClassificationFields(input: object): void {
  for (const field of forbiddenPluginClassificationFields) {
    if (Object.hasOwn(input, field)) {
      throw new TypeError(`Plugin lane classification is fixed; '${field}' is not an input field.`);
    }
  }
}

export function makePluginFactory<TOptions, TInput, TDefinition extends PluginDefinition>(
  input: PluginInputResolver<TOptions, TInput>,
  build: (resolved: TInput) => TDefinition
): PluginFactory<TOptions, TDefinition> {
  if (typeof input === "function") {
    const resolve = input as (options: TOptions) => TInput;
    return Object.freeze((options: TOptions) => build(resolve(options))) as PluginFactory<
      TOptions,
      TDefinition
    >;
  }

  return Object.freeze(() => build(input)) as PluginFactory<TOptions, TDefinition>;
}

export function frozenProjection(facts: Readonly<Record<string, unknown>>): PluginProjection {
  return Object.freeze({
    kind: "plugin.projection",
    facts: Object.freeze({ ...facts }),
  });
}

export type ServerApiPluginInput<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TApi extends AnyRouter = AnyRouter,
  TResources extends readonly ResourceRequirement[] = readonly [],
  TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
> = LanePluginInput<TCapability, TServices, TResources> & {
  readonly internal?: never;
  readonly errorStatuses?: never;
  readonly routeBase: `/${string}`;
  readonly workflows?: TWorkflows;
  readonly api: () => TApi & Router<ServerPluginContext<NoInfer<TServices>, NoInfer<TWorkflows>>>;
};

type ServerPluginResourceRequirements<
  TResources extends readonly ResourceRequirement[],
  TWorkflows extends WorkflowDispatcherUses,
> = keyof TWorkflows extends never
  ? TResources
  : readonly (TResources[number] | WorkflowDispatcherClientRequirement)[];

export interface ServerApiPluginDefinition<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TApi extends AnyRouter = AnyRouter,
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
  TWorkflows extends WorkflowDispatcherUses = WorkflowDispatcherUses,
> extends PluginDefinition<"server", "server/api", TCapability> {
  readonly id: `server.api.${TCapability}`;
  readonly services: TServices;
  readonly routeBase: `/${string}`;
  readonly resourceRequirements: ServerPluginResourceRequirements<TResources, TWorkflows>;
  readonly workflows: TWorkflows;
  readonly api: () => TApi;
}

export type ServerInternalPluginInput<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TRouter extends AnyRouter = AnyRouter,
  TResources extends readonly ResourceRequirement[] = readonly [],
  TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
> = LanePluginInput<TCapability, TServices, TResources> & {
  readonly routeBase: `/${string}`;
  readonly workflows?: TWorkflows;
  readonly errorStatuses?: Readonly<Record<string, number>>;
  readonly internal: () => TRouter &
    Router<ServerPluginContext<NoInfer<TServices>, NoInfer<TWorkflows>>>;
};

export interface ServerInternalPluginDefinition<
  TCapability extends string = string,
  TServices extends PluginServiceUses = PluginServiceUses,
  TRouter extends AnyRouter = AnyRouter,
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
  TWorkflows extends WorkflowDispatcherUses = WorkflowDispatcherUses,
> extends PluginDefinition<"server", "server/internal", TCapability> {
  readonly id: `server.internal.${TCapability}`;
  readonly services: TServices;
  readonly routeBase: `/${string}`;
  readonly resourceRequirements: ServerPluginResourceRequirements<TResources, TWorkflows>;
  readonly workflows: TWorkflows;
  readonly errorStatuses?: Readonly<Record<string, number>>;
  readonly internal: () => TRouter;
}

function includeWorkflowClientRequirements<
  TResources extends readonly ResourceRequirement[],
  TWorkflows extends WorkflowDispatcherUses,
>(
  requirements: TResources | undefined,
  workflows: TWorkflows
): ServerPluginResourceRequirements<TResources, TWorkflows> {
  const resources: ResourceRequirement[] = [...(requirements ?? [])];
  for (const use of Object.values(workflows)) {
    const source = readWorkflowDispatcherUse(use);
    if (source === undefined) throw new TypeError("A workflow dispatcher use has no cold source.");
    if (!resources.includes(source.client)) resources.push(source.client);
  }
  return Object.freeze(resources) as ServerPluginResourceRequirements<TResources, TWorkflows>;
}

function buildServerApiPlugin<
  const TCapability extends string,
  const TServices extends PluginServiceUses,
  TApi extends AnyRouter,
  const TResources extends readonly ResourceRequirement[],
  const TWorkflows extends WorkflowDispatcherUses,
>(
  input: ServerApiPluginInput<TCapability, TServices, TApi, TResources, TWorkflows>
): ServerApiPluginDefinition<TCapability, TServices, TApi, TResources, TWorkflows> {
  assertNoPluginClassificationFields(input);
  const workflows = Object.freeze({ ...input.workflows }) as TWorkflows;
  const resources = includeWorkflowClientRequirements(input.resourceRequirements, workflows);
  const services = Object.freeze({ ...input.services }) as TServices;
  const routeBase = input.routeBase;
  if (input.errorStatuses !== undefined) {
    throw new TypeError("errorStatuses belongs to server/internal only.");
  }
  const base = definePlugin({
    id: `server.api.${input.capability}` as const,
    role: "server",
    surface: "server/api",
    capability: input.capability,
    ...(input.instance === undefined ? {} : { instance: input.instance }),
    services,
    resourceRequirements: resources,
    project: ({ pluginId }) => frozenProjection({ pluginId, routeBase, lane: "server/api" }),
  });

  return Object.freeze({
    ...base,
    id: `server.api.${input.capability}` as `server.api.${TCapability}`,
    services,
    routeBase,
    resourceRequirements: resources,
    workflows,
    api: input.api,
  });
}

function snapshotErrorStatuses(statuses: Readonly<Record<string, number>>) {
  if (typeof statuses !== "object" || statuses === null || Array.isArray(statuses)) {
    throw new TypeError("Internal RPC errorStatuses must be a record of HTTP error statuses.");
  }
  const entries = Object.entries(statuses);
  for (const [code, status] of entries) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new TypeError(
        `Internal RPC errorStatuses[${code}] must be an integer from 400 through 599.`
      );
    }
  }
  return Object.freeze(Object.fromEntries(entries));
}

function buildServerInternalPlugin<
  const TCapability extends string,
  const TServices extends PluginServiceUses,
  TRouter extends AnyRouter,
  const TResources extends readonly ResourceRequirement[],
  const TWorkflows extends WorkflowDispatcherUses,
>(
  input: ServerInternalPluginInput<TCapability, TServices, TRouter, TResources, TWorkflows>
): ServerInternalPluginDefinition<TCapability, TServices, TRouter, TResources, TWorkflows> {
  assertNoPluginClassificationFields(input);
  const workflows = Object.freeze({ ...input.workflows }) as TWorkflows;
  const resources = includeWorkflowClientRequirements(input.resourceRequirements, workflows);
  const services = Object.freeze({ ...input.services }) as TServices;
  const routeBase = input.routeBase;
  const { errorStatuses } = input;
  const base = definePlugin({
    id: `server.internal.${input.capability}` as const,
    role: "server",
    surface: "server/internal",
    capability: input.capability,
    ...(input.instance === undefined ? {} : { instance: input.instance }),
    services,
    resourceRequirements: resources,
    project: ({ pluginId }) => frozenProjection({ pluginId, routeBase, lane: "server/internal" }),
  });

  return Object.freeze({
    ...base,
    id: `server.internal.${input.capability}` as `server.internal.${TCapability}`,
    services,
    routeBase,
    resourceRequirements: resources,
    workflows,
    internal: input.internal,
    ...(errorStatuses === undefined ? {} : { errorStatuses: snapshotErrorStatuses(errorStatuses) }),
  });
}

export interface ServerApiPluginBuilder {
  factory(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses,
    TApi extends AnyRouter,
    const TResources extends readonly ResourceRequirement[] = readonly [],
    const TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
  >(
    input: ServerApiPluginInput<TCapability, TServices, TApi, TResources, TWorkflows>
  ) => PluginFactory<
    void,
    ServerApiPluginDefinition<TCapability, TServices, TApi, TResources, TWorkflows>
  >;
  factory<TOptions>(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses,
    TApi extends AnyRouter,
    const TResources extends readonly ResourceRequirement[] = readonly [],
    const TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
  >(
    input: (
      options: TOptions
    ) => ServerApiPluginInput<TCapability, TServices, TApi, TResources, TWorkflows>
  ) => PluginFactory<
    TOptions,
    ServerApiPluginDefinition<TCapability, TServices, TApi, TResources, TWorkflows>
  >;
}

export interface ServerInternalPluginBuilder {
  factory(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses,
    TRouter extends AnyRouter,
    const TResources extends readonly ResourceRequirement[] = readonly [],
    const TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
  >(
    input: ServerInternalPluginInput<TCapability, TServices, TRouter, TResources, TWorkflows>
  ) => PluginFactory<
    void,
    ServerInternalPluginDefinition<TCapability, TServices, TRouter, TResources, TWorkflows>
  >;
  factory<TOptions>(): <
    const TCapability extends string,
    const TServices extends PluginServiceUses,
    TRouter extends AnyRouter,
    const TResources extends readonly ResourceRequirement[] = readonly [],
    const TWorkflows extends WorkflowDispatcherUses = Readonly<Record<never, never>>,
  >(
    input: (
      options: TOptions
    ) => ServerInternalPluginInput<TCapability, TServices, TRouter, TResources, TWorkflows>
  ) => PluginFactory<
    TOptions,
    ServerInternalPluginDefinition<TCapability, TServices, TRouter, TResources, TWorkflows>
  >;
}

export const defineServerApiPlugin: ServerApiPluginBuilder = Object.freeze({
  factory: () =>
    ((input: PluginInputResolver<unknown, ServerApiPluginInput>) =>
      makePluginFactory(input, buildServerApiPlugin)) as never,
});

export const defineServerInternalPlugin: ServerInternalPluginBuilder = Object.freeze({
  factory: () =>
    ((input: PluginInputResolver<unknown, ServerInternalPluginInput>) =>
      makePluginFactory(input, buildServerInternalPlugin)) as never,
});

export type WebRouteProjection<TModule = unknown> =
  | {
      readonly id: string;
      readonly path: string;
      readonly module: () => Promise<TModule>;
      readonly effect?: never;
    }
  | {
      readonly id: string;
      readonly path: string;
      readonly effect: WebEffectDescriptor;
      readonly module?: never;
    };

export interface WebAppPluginInput<
  TCapability extends string = string,
  TRoutes extends readonly WebRouteProjection[] = readonly WebRouteProjection[],
  TResources extends readonly ResourceRequirement[] = readonly [],
> {
  readonly capability: TCapability;
  readonly instance?: string;
  readonly routes: TRoutes;
  readonly resourceRequirements?: TResources;
}

type WebRouteProjectionSnapshot<TRoute extends WebRouteProjection> = TRoute extends {
  readonly module: () => Promise<unknown>;
}
  ? Readonly<Pick<TRoute, "id" | "path" | "module">>
  : TRoute extends { readonly effect: WebEffectDescriptor }
    ? Readonly<Pick<TRoute, "id" | "path" | "effect">>
    : never;

type WebRouteProjectionSnapshots<TRoutes extends readonly WebRouteProjection[]> = {
  readonly [TIndex in keyof TRoutes]: WebRouteProjectionSnapshot<TRoutes[TIndex]>;
};

type EmptyWebPluginServices = Readonly<Record<never, never>>;

export interface WebAppPluginDefinition<
  TCapability extends string = string,
  TRoutes extends readonly WebRouteProjection[] = readonly WebRouteProjection[],
  TResources extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
> extends PluginDefinition<"web", "web/app", TCapability, EmptyWebPluginServices> {
  readonly id: `web.app.${TCapability}`;
  readonly services: EmptyWebPluginServices;
  readonly resourceRequirements: TResources;
  readonly routes: WebRouteProjectionSnapshots<TRoutes>;
}

function assertNoWebAppCompositionFields(input: object): void {
  if (Object.hasOwn(input, "services")) {
    throw new TypeError("Web app projection does not accept 'services'.");
  }
}

function buildWebAppPlugin<
  const TCapability extends string,
  const TRoutes extends readonly WebRouteProjection[],
  const TResources extends readonly ResourceRequirement[],
>(
  input: WebAppPluginInput<TCapability, TRoutes, TResources>
): WebAppPluginDefinition<TCapability, TRoutes, TResources> {
  assertNoPluginClassificationFields(input);
  assertNoWebAppCompositionFields(input);

  const services = Object.freeze({}) as EmptyWebPluginServices;
  const resourceRequirements = Object.freeze([
    ...(input.resourceRequirements ?? []),
  ]) as unknown as TResources;
  const routeIds = new Set<string>();
  const routes = Object.freeze(
    input.routes.map((route) => {
      const { id, path, module, effect } = route;
      if (routeIds.has(id)) throw new TypeError("Web route occurrence IDs must be unique.");
      routeIds.add(id);
      if ((module === undefined) === (effect === undefined))
        throw new TypeError("A web route requires exactly one module loader or Effect descriptor.");
      if (module !== undefined) {
        if (typeof module !== "function") throw new TypeError("A web route requires a loader.");
        return Object.freeze({ id, path, module });
      }
      if (
        effect === null ||
        typeof effect !== "object" ||
        effect.kind !== "web.effect" ||
        typeof effect.effect !== "function" ||
        effect.policy === null ||
        typeof effect.policy !== "object"
      )
        throw new TypeError("A web route requires a cold web Effect descriptor.");
      return Object.freeze({ id, path, effect });
    })
  ) as unknown as WebRouteProjectionSnapshots<TRoutes>;
  const projectedRoutes = Object.freeze(routes.map(({ id, path }) => Object.freeze({ id, path })));
  const base = definePlugin({
    id: `web.app.${input.capability}` as const,
    role: "web",
    surface: "web/app",
    capability: input.capability,
    ...(input.instance === undefined ? {} : { instance: input.instance }),
    services,
    resourceRequirements,
    project: ({ pluginId }) =>
      frozenProjection({
        pluginId,
        lane: "web/app",
        routes: projectedRoutes,
      }),
  });

  return Object.freeze({
    ...base,
    id: `web.app.${input.capability}` as `web.app.${TCapability}`,
    services,
    resourceRequirements,
    routes,
  });
}

export interface WebAppPluginBuilder {
  factory(): <
    const TCapability extends string,
    const TRoutes extends readonly WebRouteProjection[],
    const TResources extends readonly ResourceRequirement[] = readonly [],
  >(
    input: WebAppPluginInput<TCapability, TRoutes, TResources>
  ) => PluginFactory<void, WebAppPluginDefinition<TCapability, TRoutes, TResources>>;
  factory<TOptions>(): <
    const TCapability extends string,
    const TRoutes extends readonly WebRouteProjection[],
    const TResources extends readonly ResourceRequirement[] = readonly [],
  >(
    input: (options: TOptions) => WebAppPluginInput<TCapability, TRoutes, TResources>
  ) => PluginFactory<TOptions, WebAppPluginDefinition<TCapability, TRoutes, TResources>>;
}

export const defineWebAppPlugin: WebAppPluginBuilder = Object.freeze({
  factory: () =>
    ((input: PluginInputResolver<unknown, WebAppPluginInput>) =>
      makePluginFactory(input, buildWebAppPlugin)) as never,
});
