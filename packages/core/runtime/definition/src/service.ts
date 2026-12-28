import type { AnyNestedClient } from "@orpc/client";
import {
  type ErrorMap,
  oc,
  type RouterContract,
  type RouterContractClient,
  type Schema,
} from "@orpc/contract";
import type { EffectClient, WithEffectContext } from "@orpc/effect";
import { implement, os, type ProcedureClientOptions } from "@orpc/server";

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
  readonly metadataDefaults?: Readonly<Record<string, unknown>>;
  readonly baseline?: Readonly<Record<string, unknown>>;
  readonly oc: typeof oc;
  readonly createMiddleware: typeof createMiddleware;
  readonly createImplementer: typeof implement;
}

export function defineService<
  const TId extends string,
  const TDependencies extends Readonly<Record<string, ServiceDependencyDeclaration>>,
  TScope = undefined,
  TConfig = undefined,
  TInvocation = undefined,
>(
  input: Omit<
    ServiceDefinition<TId, TDependencies, TScope, TConfig, TInvocation>,
    "kind" | "oc" | "createMiddleware" | "createImplementer"
  >
): ServiceDefinition<TId, TDependencies, TScope, TConfig, TInvocation> {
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
  readonly clients: ServiceClientAssembly;
  readonly deps: {
    readonly [K in keyof TDefinition["deps"]]: TDefinition["deps"][K] extends ResourceDependency<
      infer R
    >
      ? RuntimeResourceValue<R>
      : TDefinition["deps"][K] extends ServiceDependency<infer S>
        ? BoundClientOf<S>
        : unknown;
  };
} & ConstructionLane<
  "scope",
  TDefinition extends ServiceDefinition<string, infer _D, infer S> ? S : never
> &
  ConstructionLane<
    "config",
    TDefinition extends ServiceDefinition<string, infer _D, infer _S, infer C> ? C : never
  >;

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

type ServiceInvocation<TDefinition extends ServiceDefinition> =
  TDefinition extends ServiceDefinition<string, infer _D, infer _S, infer _C, infer I> ? I : never;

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
  construct(input: ServiceConstructorInput<ServiceDefinition>): BoundClientOf<S>;
}

// A copied handle cannot select an implementation. No payload lives on a discoverable symbol.
const sealedServices = new WeakMap<ServiceRuntimeExport, SealedService>();

/** Private runtime access. Never project this reader through a public SDK entry. */
export function readServiceExport<S extends ServiceRuntimeExport>(service: S): SealedService<S> {
  const sealed = sealedServices.get(service);
  if (sealed === undefined) throw new TypeError("Expected a service sealed by this SDK instance.");
  return sealed as SealedService<S>;
}

export function sealService<
  const TDefinition extends ServiceDefinition,
  const TContract extends RouterContract,
>(
  definition: TDefinition,
  input: {
    readonly contract: TContract;
    readonly construct: (
      input: ServiceConstructorInput<TDefinition>
    ) => ConstructionBoundServiceClient<
      InvocationBoundEffectServiceClient<TContract>,
      ServiceInvocation<TDefinition>
    >;
  }
): ServiceRuntimeExport<
  TDefinition["id"],
  InvocationBoundEffectServiceClient<TContract>,
  ServiceInvocation<TDefinition>
> {
  const { contract, construct } = input;
  if (
    definition.kind !== "service.definition" ||
    contract == null ||
    typeof construct !== "function"
  ) {
    throw new TypeError("A service requires its definition, callable contract and constructor.");
  }
  const handle = Object.freeze({
    kind: "service.runtime-export",
    serviceId: definition.id,
  }) as ServiceRuntimeExport<
    TDefinition["id"],
    InvocationBoundEffectServiceClient<TContract>,
    ServiceInvocation<TDefinition>
  >;
  sealedServices.set(handle, Object.freeze({ definition, contract, construct }) as SealedService);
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
