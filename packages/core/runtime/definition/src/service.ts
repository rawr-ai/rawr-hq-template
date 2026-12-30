import type { AnyNestedClient } from "@orpc/client";
import {
  type ErrorMap,
  oc,
  type RouterContract,
  type RouterContractClient,
  type Schema,
} from "@orpc/contract";
import type { EffectClient, WithEffectContext } from "@orpc/effect";
import {
  type AnyRouter,
  createRouterClient,
  type InferRouterInitialContext,
  implement,
  os,
  type ProcedureClientOptions,
} from "@orpc/server";
import { Predicate } from "effect";

import type { RuntimeSchema } from "../../schema/src/runtime-schema";
import type { RuntimeResource, RuntimeResourceValue } from "./resource";

const createMiddleware: typeof os.middleware = os.middleware.bind(os);

export interface ResourceDependency<TResource extends RuntimeResource = RuntimeResource> {
  readonly kind: "service.dependency.resource";
  readonly resource: TResource;
}

export interface ServiceDependency<TService extends ServiceRuntimeExport = ServiceRuntimeExport> {
  readonly kind: "service.dependency.service";
  readonly service: TService;
}

export interface SemanticDependency {
  readonly kind: "service.dependency.semantic";
  readonly adapterId: string;
}

export type ServiceDependencyDeclaration =
  ResourceDependency | ServiceDependency | SemanticDependency;

export const resourceDep = <const TResource extends RuntimeResource>(
  resource: TResource
): ResourceDependency<TResource> =>
  Object.freeze({ kind: "service.dependency.resource", resource });

export const serviceDep = <const TService extends ServiceRuntimeExport>(
  service: TService
): ServiceDependency<TService> => {
  readServiceExport(service);
  return Object.freeze({ kind: "service.dependency.service", service });
};

export const semanticDep = (adapterId: string): SemanticDependency =>
  Object.freeze({ kind: "service.dependency.semantic", adapterId });

declare const serviceSchemaValues: unique symbol;

export interface ServiceDefinition<
  TId extends string = string,
  TDependencies extends Readonly<Record<string, ServiceDependencyDeclaration>> = Readonly<
    Record<string, ServiceDependencyDeclaration>
  >,
  TScope = unknown,
  TConfig = unknown,
  TInvocation = unknown,
> {
  readonly kind: "service.definition";
  readonly id: TId;
  readonly deps: TDependencies;
  readonly scope?: RuntimeSchema<TScope>;
  readonly config?: RuntimeSchema<TConfig>;
  readonly invocation?: RuntimeSchema<TInvocation>;
  // Preserve inferred values when an omitted schema is narrowed to an absent field.
  readonly [serviceSchemaValues]?: readonly [TScope, TConfig, TInvocation];
  readonly metadataDefaults?: Readonly<Record<string, unknown>>;
  readonly baseline?: Readonly<Record<string, unknown>>;
  readonly oc: typeof oc;
  readonly createMiddleware: typeof createMiddleware;
  readonly createImplementer: typeof implement;
}

type ServiceInput = Omit<
  ServiceDefinition,
  "kind" | "oc" | "createMiddleware" | "createImplementer" | typeof serviceSchemaValues
>;
type SchemaLane = "scope" | "config" | "invocation";
type LaneValue<Schema, Absent = undefined> = Schema extends RuntimeSchema<infer T> ? T : Absent;
type PublicSchema<S> = S extends RuntimeSchema<infer T> ? RuntimeSchema<T> : undefined;

// A schema can itself validate undefined. Preserve which schemas were supplied,
// including optional fields from a conditional spread.
type DefinedService<Input> = Input extends ServiceInput
  ? ServiceDefinition<
      Input["id"],
      Input["deps"],
      LaneValue<Input["scope"]>,
      LaneValue<Input["config"]>,
      LaneValue<Input["invocation"]>
    > & {
      readonly [K in keyof Input as K extends SchemaLane ? K : never]: PublicSchema<Input[K]>;
    } & { readonly [K in Exclude<SchemaLane, keyof Input>]?: never }
  : never;

export function defineService<const Input extends ServiceInput>(
  input: Input & Record<Exclude<keyof Input, keyof ServiceInput>, never>
): DefinedService<Input>;
export function defineService(input: ServiceInput): ServiceDefinition {
  return Object.freeze({
    ...input,
    kind: "service.definition",
    deps: Object.freeze({ ...input.deps }),
    oc,
    createMiddleware,
    createImplementer: implement,
  });
}

type ConstructionLane<K extends string, T> = [T] extends [undefined]
  ? { readonly [P in K]?: undefined }
  : { readonly [P in K]: T };

export type ServiceConstructorInput<TDefinition extends ServiceDefinition> = {
  readonly deps: {
    readonly [K in keyof TDefinition["deps"]]: TDefinition["deps"][K] extends ResourceDependency<
      infer R
    >
      ? RuntimeResourceValue<R>
      : TDefinition["deps"][K] extends ServiceDependency<infer S>
        ? BoundClientOf<S>
        : unknown;
  };
} & ConstructionLane<"scope", LaneValue<TDefinition["scope"]>> &
  ConstructionLane<"config", LaneValue<TDefinition["config"]>>;

/** Process-owned native client assembly; the service retains its private router. */
export interface ServiceClientAssembly {
  bind<TContext extends object, TClient extends AnyNestedClient>(input: {
    readonly context: () => TContext;
    readonly createNativeClient: (
      options: ProcedureClientOptions<
        TContext & WithEffectContext<never>,
        Schema<unknown>,
        ErrorMap,
        object
      >
    ) => TClient;
  }): EffectClient<TClient>;
}

export type InvocationBoundEffectServiceClient<TContract extends RouterContract> = EffectClient<
  RouterContractClient<TContract>
>;

export interface ConstructionBoundServiceClient<TClient = unknown, TInvocation = unknown> {
  readonly kind: "service.client.construction-bound";
  readonly serviceId: string;
  withInvocation(input: ConstructionLane<"invocation", TInvocation>): TClient;
}

type ServiceInvocation<D extends ServiceDefinition> = LaneValue<D["invocation"]>;

declare const boundClient: unique symbol;

/** The opaque selection carries only the caller's typed invocation and operations. */
export interface ServiceRuntimeExport<
  TId extends string = string,
  TClient = unknown,
  TInvocation = unknown,
> {
  readonly kind: "service.runtime-export";
  readonly serviceId: TId;
  readonly [boundClient]: ConstructionBoundServiceClient<TClient, TInvocation>;
}

export type BoundClientOf<S extends ServiceRuntimeExport> = S[typeof boundClient];

export type ServiceOf<TDefinition extends ServiceDefinition> = TDefinition;

interface SealedService<S extends ServiceRuntimeExport = ServiceRuntimeExport> {
  readonly definition: ServiceDefinition;
  readonly contract: RouterContract;
  construct(
    clients: ServiceClientAssembly,
    ready: ServiceConstructorInput<ServiceDefinition>
  ): BoundClientOf<S>;
}

// A copied handle cannot select an implementation. No payload lives on a discoverable symbol.
const sealedServices = new WeakMap<ServiceRuntimeExport, SealedService>();

/** Private runtime access. Never project this reader through a public SDK entry. */
export function readServiceExport<S extends ServiceRuntimeExport>(service: S): SealedService<S> {
  const sealed = sealedServices.get(service);
  if (sealed === undefined) throw new TypeError("Expected a service sealed by this SDK instance.");
  return sealed as SealedService<S>;
}

type EmptyLane = Readonly<Record<PropertyKey, never>>;
type ReadyContext<D extends ServiceDefinition> = {
  deps: ServiceConstructorInput<D>["deps"];
  scope: LaneValue<D["scope"], EmptyLane>;
  config: LaneValue<D["config"], EmptyLane>;
};
type ExecutionContext<D extends ServiceDefinition> = WithEffectContext<never> & {
  invocation: LaneValue<D["invocation"], EmptyLane>;
  provided: EmptyLane;
};
type StableLanes = { readonly deps?: unknown; readonly scope?: unknown; readonly config?: unknown };
type Projected<C> = Pick<C, Extract<keyof C, keyof StableLanes>>;
type Synchronous<T> = T & (T extends object ? { readonly then?: never } : unknown);
type Projection<D extends ServiceDefinition, C> = (
  ready: ServiceConstructorInput<D>
) => Projected<C> & StableLanes & { readonly then?: never };
type ServiceProjection<D extends ServiceDefinition, C> = [
  ReadyContext<D> & ExecutionContext<D>,
] extends [C]
  ? { readonly project?: Projection<D, C> }
  : [Projected<C> & ExecutionContext<D>] extends [C]
    ? { readonly project: Projection<D, C> }
    : never;

function synchronous<T>(value: T): T {
  if (Predicate.isPromiseLike(value)) {
    void Promise.resolve(value).catch(() => undefined);
    throw new TypeError("Service projection and invocation capture must be synchronous.");
  }
  return value;
}

/** Select implemented procedures. The SDK binds that same view through the process bridge. */
export function sealService<D extends ServiceDefinition, V extends AnyRouter & RouterContract>(
  definition: D,
  input: {
    readonly view: V;
    readonly captureInvocation?: [D["invocation"]] extends [undefined]
      ? never
      : (value: ServiceInvocation<D>) => Synchronous<ServiceInvocation<D>>;
  } & ServiceProjection<NoInfer<D>, InferRouterInitialContext<NoInfer<V>>>
): ServiceRuntimeExport<D["id"], InvocationBoundEffectServiceClient<V>, ServiceInvocation<D>>;
export function sealService<D extends ServiceDefinition>(
  definition: D,
  input: {
    readonly view: AnyRouter & RouterContract;
    readonly project?: (ready: ServiceConstructorInput<D>) => StableLanes;
    readonly captureInvocation?: (value: ServiceInvocation<D>) => ServiceInvocation<D>;
  }
): ServiceRuntimeExport {
  const { view, project, captureInvocation } = input;
  if (
    definition.kind !== "service.definition" ||
    view == null ||
    "contract" in input ||
    "construct" in input
  ) {
    throw new TypeError("A service requires its definition and a single implemented view.");
  }
  const handle = Object.freeze({
    kind: "service.runtime-export",
    serviceId: definition.id,
  }) as ServiceRuntimeExport;
  const construct = (clients: ServiceClientAssembly, ready: ServiceConstructorInput<D>) => {
    const stable =
      project === undefined
        ? {
            deps: ready.deps,
            scope: definition.scope === undefined ? {} : ready.scope,
            config: definition.config === undefined ? {} : ready.config,
          }
        : synchronous(project(ready));
    // Read each projected lane once. Extra fields must never supply execution context.
    const { deps, scope, config } = stable;
    return {
      kind: "service.client.construction-bound",
      serviceId: definition.id,
      withInvocation({ invocation }: { readonly invocation: ServiceInvocation<D> }) {
        const captured =
          captureInvocation === undefined ? invocation : synchronous(captureInvocation(invocation));
        return clients.bind({
          context: () => ({
            deps,
            scope,
            config,
            invocation: definition.invocation === undefined ? {} : captured,
            provided: {},
          }),
          createNativeClient: (options) => createRouterClient(view, options),
        });
      },
    };
  };
  sealedServices.set(
    handle,
    Object.freeze({ definition, contract: view, construct }) as SealedService
  );
  return handle;
}

const serviceUseCarrier = Symbol("habitat.service-use.carrier");

interface RuntimeConfigRefInput {
  readonly kind: "runtime.config";
  readonly key: string;
}

interface ServiceDependencyBindingInput {
  readonly instance?: string;
  readonly scope?: RuntimeConfigRefInput;
  readonly config?: RuntimeConfigRefInput;
  readonly dependencies?: Readonly<Record<string, ServiceDependencyBindingInput>>;
}

interface ServiceUseBindingInput {
  readonly scope?: RuntimeConfigRefInput;
  readonly config?: RuntimeConfigRefInput;
  readonly dependencies?: Readonly<Record<string, ServiceDependencyBindingInput>>;
}

interface ServiceUseCarrier<TService extends ServiceRuntimeExport> {
  readonly service: TService;
  readonly binding?: ServiceUseBindingInput;
}

export interface ServiceUse<TService extends ServiceRuntimeExport = ServiceRuntimeExport> {
  readonly kind: "service.use";
  readonly serviceId: string;
  readonly serviceInstance?: string;
  readonly [serviceUseCarrier]: ServiceUseCarrier<TService>;
}

export type ServiceUses = Readonly<Record<string, ServiceUse>>;

// A declared alias is required. An index signature can describe a map with no entries.
export type ServiceClients<TUses extends ServiceUses> = {
  readonly [TKey in keyof TUses]: TUses[TKey] extends ServiceUse<infer TService>
    ? BoundClientOf<TService> | ({} extends Record<TKey, unknown> ? undefined : never)
    : never;
};

const bindingKeys = new Set(["scope", "config", "dependencies"]);
const dependencyBindingKeys = new Set(["instance", "scope", "config", "dependencies"]);
const runtimeConfigRefKeys = new Set(["kind", "key"]);

function assertPlainRecord(
  value: unknown,
  label: string
): asserts value is Record<PropertyKey, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object.`);
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${label} must be a plain object.`);
  }
}

function assertOnlyKeys(
  value: Record<PropertyKey, unknown>,
  keys: ReadonlySet<string>,
  label: string
): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !keys.has(key)) {
      throw new TypeError(`${label} contains an unknown field.`);
    }
  }
}

function copyRuntimeConfigRef(value: unknown, label: string): RuntimeConfigRefInput {
  assertPlainRecord(value, label);
  assertOnlyKeys(value, runtimeConfigRefKeys, label);

  if (value.kind !== "runtime.config" || typeof value.key !== "string" || value.key.length === 0) {
    throw new TypeError(`${label} must contain a nonempty runtime config key.`);
  }

  return Object.freeze({ kind: "runtime.config", key: value.key });
}

function copyDependencyBindings(
  value: unknown,
  serviceDefinition: ServiceDefinition,
  active: WeakSet<object>
): Readonly<Record<string, ServiceDependencyBindingInput>> {
  assertPlainRecord(value, "Service dependency bindings");

  if (active.has(value)) {
    throw new TypeError("Service dependency bindings must form a tree.");
  }

  active.add(value);
  try {
    const bindings: [string, ServiceDependencyBindingInput][] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        throw new TypeError("Service dependency binding keys must be strings.");
      }
      if (!Object.hasOwn(serviceDefinition.deps, key)) {
        throw new TypeError("Service dependency binding key is not an immediate dependency.");
      }

      const dependency = serviceDefinition.deps[key];
      if (dependency.kind !== "service.dependency.service") {
        throw new TypeError("Service dependency bindings may target only service dependencies.");
      }

      bindings.push([
        key,
        copyServiceDependencyBinding(
          value[key],
          readServiceExport(dependency.service).definition,
          active
        ),
      ]);
    }

    return Object.freeze(Object.fromEntries(bindings));
  } finally {
    active.delete(value);
  }
}

function copyServiceDependencyBinding(
  value: unknown,
  serviceDefinition: ServiceDefinition,
  active: WeakSet<object>
): ServiceDependencyBindingInput {
  assertPlainRecord(value, "Service dependency binding");
  assertOnlyKeys(value, dependencyBindingKeys, "Service dependency binding");

  if (active.has(value)) {
    throw new TypeError("Service dependency bindings must form a tree.");
  }

  active.add(value);
  try {
    if (
      value.instance !== undefined &&
      (typeof value.instance !== "string" || value.instance.length === 0)
    ) {
      throw new TypeError("A service dependency instance must be a nonempty string.");
    }

    const scope =
      value.scope === undefined
        ? undefined
        : copyRuntimeConfigRef(value.scope, "Service dependency scope");
    const config =
      value.config === undefined
        ? undefined
        : copyRuntimeConfigRef(value.config, "Service dependency config");
    const dependencies =
      value.dependencies === undefined
        ? undefined
        : copyDependencyBindings(value.dependencies, serviceDefinition, active);

    return Object.freeze({
      ...(value.instance === undefined ? {} : { instance: value.instance }),
      ...(scope === undefined ? {} : { scope }),
      ...(config === undefined ? {} : { config }),
      ...(dependencies === undefined ? {} : { dependencies }),
    });
  } finally {
    active.delete(value);
  }
}

function copyServiceUseBinding(
  value: unknown,
  serviceDefinition: ServiceDefinition
): ServiceUseBindingInput {
  assertPlainRecord(value, "Service use binding");
  assertOnlyKeys(value, bindingKeys, "Service use binding");

  const active = new WeakSet<object>();
  active.add(value);
  try {
    const scope =
      value.scope === undefined ? undefined : copyRuntimeConfigRef(value.scope, "Service scope");
    const config =
      value.config === undefined ? undefined : copyRuntimeConfigRef(value.config, "Service config");
    const dependencies =
      value.dependencies === undefined
        ? undefined
        : copyDependencyBindings(value.dependencies, serviceDefinition, active);

    return Object.freeze({
      ...(scope === undefined ? {} : { scope }),
      ...(config === undefined ? {} : { config }),
      ...(dependencies === undefined ? {} : { dependencies }),
    });
  } finally {
    active.delete(value);
  }
}

export function useService<const TService extends ServiceRuntimeExport>(
  service: TService,
  options: {
    readonly instance?: string;
    readonly binding?: ServiceUseBindingInput;
  } = {}
): ServiceUse<TService> {
  if (
    options.instance !== undefined &&
    (typeof options.instance !== "string" || options.instance.length === 0)
  ) {
    throw new TypeError("A service instance must be a nonempty string.");
  }
  const serviceDefinition = readServiceExport(service).definition;
  const binding =
    options.binding === undefined
      ? undefined
      : copyServiceUseBinding(options.binding, serviceDefinition);
  const serviceUse = {
    kind: "service.use" as const,
    serviceId: serviceDefinition.id,
    ...(options.instance === undefined ? {} : { serviceInstance: options.instance }),
  };

  Object.defineProperty(serviceUse, serviceUseCarrier, {
    configurable: false,
    enumerable: false,
    value: Object.freeze({
      service,
      ...(binding === undefined ? {} : { binding }),
    }),
    writable: false,
  });

  return Object.freeze(serviceUse) as ServiceUse<TService>;
}

export function readServiceUse<TService extends ServiceRuntimeExport>(
  serviceUse: ServiceUse<TService>
): ServiceUseCarrier<TService> {
  return serviceUse[serviceUseCarrier];
}
