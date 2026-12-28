import { ReadonlyObject, type Static, Type } from "typebox";

import {
  type AppRole,
  AppRoleSchema,
  type Entrypoint,
  ProcessPluginIdentitySchema,
  readProcessPluginSelection,
} from "../../definition/src/app";
import type { PluginDefinition } from "../../definition/src/plugin";
import {
  readServiceExport,
  readServiceUse,
  type ServiceDefinition,
  type ServiceDependencyDeclaration,
  type ServiceRuntimeExport,
} from "../../definition/src/service";
import { RuntimeSchema } from "../../schema/src/index";

const closed = { additionalProperties: false } as const;

export const NormalizedAppRoleSchema = AppRoleSchema;

const NormalizedResourceLifetimeSchema = Type.Union([
  Type.Literal("process"),
  Type.Literal("role"),
]);

export const NormalizedRuntimeLaunchIdentitySchema = ReadonlyObject(
  Type.Object({
    app: Type.String(),
    process: Type.String(),
    entrypoint: Type.String(),
    deployment: Type.String(),
    source: Type.String(),
  }),
  closed
);

export const NormalizedPluginIdentitySchema = ProcessPluginIdentitySchema;

export const NormalizedSurfaceRequirementSchema = ReadonlyObject(
  Type.Object({
    plugin: NormalizedPluginIdentitySchema,
    role: NormalizedAppRoleSchema,
    surface: Type.String(),
    capability: Type.String(),
  }),
  closed
);

export const NormalizedResourceRequirementIdentitySchema = ReadonlyObject(
  Type.Object({
    resourceId: Type.String(),
    lifetime: NormalizedResourceLifetimeSchema,
    role: Type.Optional(NormalizedAppRoleSchema),
    instance: Type.Optional(Type.String()),
  }),
  closed
);

export const NormalizedRuntimeTopologyEdgeSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("process.resource"),
      processId: Type.String(),
      resource: NormalizedResourceRequirementIdentitySchema,
    }),
    closed
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("app.plugin"),
      appId: Type.String(),
      plugin: NormalizedPluginIdentitySchema,
    }),
    closed
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("plugin.resource"),
      plugin: NormalizedPluginIdentitySchema,
      resource: NormalizedResourceRequirementIdentitySchema,
    }),
    closed
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("service.service"),
      serviceId: Type.String(),
      dependencyServiceId: Type.String(),
    }),
    closed
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("service.resource"),
      serviceId: Type.String(),
      resourceId: Type.String(),
    }),
    closed
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("service.semantic"),
      serviceId: Type.String(),
      adapterId: Type.String(),
    }),
    closed
  ),
]);

export const NormalizedRuntimeTopologySchema = ReadonlyObject(
  Type.Object({
    identity: NormalizedRuntimeLaunchIdentitySchema,
    profileId: Type.String(),
    pluginIdentities: ReadonlyObject(Type.Array(NormalizedPluginIdentitySchema)),
    roleRequirements: ReadonlyObject(Type.Array(NormalizedAppRoleSchema)),
    surfaceRequirements: ReadonlyObject(Type.Array(NormalizedSurfaceRequirementSchema)),
    resourceRequirementIdentities: ReadonlyObject(
      Type.Array(NormalizedResourceRequirementIdentitySchema)
    ),
    edges: ReadonlyObject(Type.Array(NormalizedRuntimeTopologyEdgeSchema)),
  }),
  closed
);

export type NormalizedPluginIdentity = Static<typeof NormalizedPluginIdentitySchema>;
export type NormalizedSurfaceRequirement = Static<typeof NormalizedSurfaceRequirementSchema>;
export type NormalizedResourceRequirementIdentity = Static<
  typeof NormalizedResourceRequirementIdentitySchema
>;
export type NormalizedRuntimeTopologyEdge = Static<typeof NormalizedRuntimeTopologyEdgeSchema>;
export type NormalizedRuntimeTopology = Static<typeof NormalizedRuntimeTopologySchema>;

export const NormalizedRuntimeTopologyRuntimeSchema = RuntimeSchema.fromTypeBox(
  NormalizedRuntimeTopologySchema
);

type Tuple = readonly string[];

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTuples(left: Tuple, right: Tuple): number {
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const order = compareStrings(left[index] ?? "", right[index] ?? "");
    if (order !== 0) return order;
  }

  return 0;
}

function pluginTuple(plugin: NormalizedPluginIdentity): Tuple {
  return [plugin.pluginId, plugin.instance ?? ""];
}

function surfaceTuple(surface: NormalizedSurfaceRequirement): Tuple {
  return [
    surface.plugin.pluginId,
    surface.plugin.instance ?? "",
    surface.role,
    surface.surface,
    surface.capability,
  ];
}

function resourceTuple(resource: NormalizedResourceRequirementIdentity): Tuple {
  return [resource.resourceId, resource.lifetime, resource.role ?? "", resource.instance ?? ""];
}

function edgeTuple(edge: NormalizedRuntimeTopologyEdge): Tuple {
  switch (edge.kind) {
    case "process.resource":
      return [edge.kind, edge.processId, ...resourceTuple(edge.resource)];
    case "app.plugin":
      return [edge.kind, edge.appId, edge.plugin.pluginId, edge.plugin.instance ?? ""];
    case "plugin.resource":
      return [
        edge.kind,
        edge.plugin.pluginId,
        edge.plugin.instance ?? "",
        edge.resource.resourceId,
        edge.resource.lifetime,
        edge.resource.role ?? "",
        edge.resource.instance ?? "",
      ];
    case "service.service":
      return [edge.kind, edge.serviceId, edge.dependencyServiceId];
    case "service.resource":
      return [edge.kind, edge.serviceId, edge.resourceId];
    case "service.semantic":
      return [edge.kind, edge.serviceId, edge.adapterId];
  }
}

function tupleKey(tuple: Tuple): string {
  return JSON.stringify(tuple);
}

function refuse(reason: string): never {
  throw new TypeError(`Runtime topology derivation refused: ${reason}.`);
}

function addUniqueTuple(seen: Set<string>, tuple: Tuple, subject: string): void {
  const key = tupleKey(tuple);
  if (seen.has(key)) refuse(`duplicate ${subject}`);
  seen.add(key);
}

function assertSelectedIdentity(entrypoint: Entrypoint, profileId: string): void {
  if (entrypoint.identity.app !== entrypoint.app.id) refuse("app identity mismatch");
  if (entrypoint.identity.process !== entrypoint.process.id) refuse("process identity mismatch");
  if (entrypoint.identity.entrypoint !== entrypoint.id) refuse("entrypoint identity mismatch");
  if (profileId !== entrypoint.profile.id) refuse("profile identity mismatch");
}

function assertAcyclicServiceEdges(edges: readonly NormalizedRuntimeTopologyEdge[]): void {
  const dependencies = new Map<string, Set<string>>();
  const incomingEdges = new Map<string, number>();

  for (const edge of edges) {
    if (edge.kind !== "service.service") continue;

    const serviceDependencies = dependencies.get(edge.serviceId) ?? new Set<string>();
    serviceDependencies.add(edge.dependencyServiceId);
    dependencies.set(edge.serviceId, serviceDependencies);
    incomingEdges.set(edge.serviceId, incomingEdges.get(edge.serviceId) ?? 0);
    incomingEdges.set(
      edge.dependencyServiceId,
      (incomingEdges.get(edge.dependencyServiceId) ?? 0) + 1
    );
    if (!dependencies.has(edge.dependencyServiceId)) {
      dependencies.set(edge.dependencyServiceId, new Set());
    }
  }

  const ready = [...incomingEdges]
    .filter(([, incoming]) => incoming === 0)
    .map(([serviceId]) => serviceId)
    .sort(compareStrings);
  let visited = 0;

  while (ready.length > 0) {
    const serviceId = ready.pop();
    if (serviceId === undefined) break;
    visited += 1;

    for (const dependencyServiceId of dependencies.get(serviceId) ?? []) {
      const remaining = (incomingEdges.get(dependencyServiceId) ?? 0) - 1;
      incomingEdges.set(dependencyServiceId, remaining);
      if (remaining === 0) ready.push(dependencyServiceId);
    }
  }

  if (visited !== incomingEdges.size) refuse("cyclic service dependencies");
}

function recursivelyCopyAndFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => recursivelyCopyAndFreeze(item))) as T;
  }

  if (value !== null && typeof value === "object") {
    const copy = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, recursivelyCopyAndFreeze(item)])
    );
    return Object.freeze(copy) as T;
  }

  return value;
}

function dependencyEdge(
  service: ServiceDefinition,
  dependency: ServiceDependencyDeclaration
): NormalizedRuntimeTopologyEdge {
  switch (dependency.kind) {
    case "service.dependency.service":
      return {
        kind: "service.service",
        serviceId: service.id,
        dependencyServiceId: dependency.service.serviceId,
      };
    case "service.dependency.resource":
      return {
        kind: "service.resource",
        serviceId: service.id,
        resourceId: dependency.resource.id,
      };
    case "service.dependency.semantic":
      return {
        kind: "service.semantic",
        serviceId: service.id,
        adapterId: dependency.adapterId,
      };
  }
}

function pluginIdentityOf(plugin: PluginDefinition): NormalizedPluginIdentity {
  return {
    pluginId: plugin.id,
    ...(plugin.instance === undefined ? {} : { instance: plugin.instance }),
  };
}

function resolvePluginRoots(
  entrypoint: Entrypoint,
  roles: ReadonlySet<AppRole>
): readonly PluginDefinition[] {
  const { plugins } = entrypoint.app;
  const identities = readProcessPluginSelection(entrypoint.process);
  if (identities === undefined) {
    return Object.freeze(plugins.filter((plugin) => roles.has(plugin.role)));
  }

  const requested = new Set<string>();
  for (const identity of identities) {
    addUniqueTuple(requested, pluginTuple(identity), "process plugin identity");
  }

  // Preserve app order and detect collisions across roles before checking membership.
  const selected = new Map<string, PluginDefinition>();
  for (const plugin of plugins) {
    const key = tupleKey(pluginTuple(pluginIdentityOf(plugin)));
    if (!requested.has(key)) continue;
    if (selected.has(key)) refuse(`ambiguous process plugin identity ${key}`);
    selected.set(key, plugin);
  }
  for (const identity of identities) {
    const key = tupleKey(pluginTuple(identity));
    const plugin = selected.get(key);
    // A normalized collision key groups omitted and empty instances. The selection matches exactly.
    if (plugin === undefined || plugin.instance !== identity.instance) {
      refuse(`unresolved process plugin identity ${key}`);
    }
    if (!roles.has(plugin.role)) refuse(`process plugin identity ${key} has an unselected role`);
  }
  return Object.freeze([...selected.values()]);
}

interface RuntimeTopologyInput {
  readonly entrypoint: Entrypoint;
  readonly profileId: string;
}

export function resolveRuntimeTopology(input: RuntimeTopologyInput): {
  readonly topology: NormalizedRuntimeTopology;
  readonly pluginRoots: readonly PluginDefinition[];
} {
  const { entrypoint, profileId } = input;
  assertSelectedIdentity(entrypoint, profileId);

  const pluginIdentities: NormalizedPluginIdentity[] = [];
  const roleRequirements = [...entrypoint.process.roles];
  const surfaceRequirements: NormalizedSurfaceRequirement[] = [];
  const edges: NormalizedRuntimeTopologyEdge[] = [];
  const pluginKeys = new Set<string>();
  const roles = new Set(roleRequirements);
  const surfaceKeys = new Set<string>();
  const edgeKeys = new Set<string>();

  const addEdge = (edge: NormalizedRuntimeTopologyEdge): void => {
    const key = tupleKey(edgeTuple(edge));
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
  };

  if (roles.size !== roleRequirements.length) refuse("duplicate process role");

  const pluginRoots = resolvePluginRoots(entrypoint, roles);
  for (const requirement of entrypoint.process.resourceRequirements ?? []) {
    if (requirement.role !== undefined && !roles.has(requirement.role)) {
      refuse("process resource has an unselected role");
    }
    addEdge({
      kind: "process.resource",
      processId: entrypoint.process.id,
      resource: {
        resourceId: requirement.resource.id,
        lifetime: requirement.lifetime ?? requirement.resource.defaultLifetime,
        ...(requirement.role === undefined ? {} : { role: requirement.role }),
        ...(requirement.instance === undefined ? {} : { instance: requirement.instance }),
      },
    });
  }

  const serviceRoots: ServiceRuntimeExport[] = [];

  for (const plugin of pluginRoots) {
    const pluginIdentity = pluginIdentityOf(plugin);
    addUniqueTuple(pluginKeys, pluginTuple(pluginIdentity), "plugin identity");
    pluginIdentities.push(pluginIdentity);

    const surfaceRequirement: NormalizedSurfaceRequirement = {
      plugin: pluginIdentity,
      role: plugin.role,
      surface: plugin.surface,
      capability: plugin.capability,
    };
    addUniqueTuple(surfaceKeys, surfaceTuple(surfaceRequirement), "surface requirement");
    surfaceRequirements.push(surfaceRequirement);

    addEdge({ kind: "app.plugin", appId: entrypoint.app.id, plugin: pluginIdentity });

    for (const requirement of plugin.resourceRequirements) {
      const resource: NormalizedResourceRequirementIdentity = {
        resourceId: requirement.resource.id,
        lifetime: requirement.lifetime ?? requirement.resource.defaultLifetime,
        ...(requirement.role === undefined ? {} : { role: requirement.role }),
        ...(requirement.instance === undefined ? {} : { instance: requirement.instance }),
      };
      addEdge({ kind: "plugin.resource", plugin: pluginIdentity, resource });
    }

    for (const serviceUse of Object.values(plugin.services)) {
      const carrier = readServiceUse(serviceUse);
      if (carrier === undefined || serviceUse.serviceId !== carrier.service.serviceId) {
        refuse("service-use identity mismatch");
      }
      serviceRoots.push(carrier.service);
    }
  }

  const pendingServices = [...serviceRoots];
  const servicesById = new Map<string, ServiceRuntimeExport>();

  while (pendingServices.length > 0) {
    const serviceExport = pendingServices.pop();
    if (serviceExport === undefined) continue;
    const service = readServiceExport(serviceExport).definition;
    const prior = servicesById.get(service.id);
    if (prior !== undefined) {
      if (prior !== serviceExport) refuse("conflicting complete service export");
      continue;
    }
    servicesById.set(service.id, serviceExport);

    for (const dependency of Object.values(service.deps)) {
      addEdge(dependencyEdge(service, dependency));
      if (dependency.kind === "service.dependency.service") {
        pendingServices.push(dependency.service);
      }
    }
  }

  assertAcyclicServiceEdges(edges);

  pluginIdentities.sort((left, right) => compareTuples(pluginTuple(left), pluginTuple(right)));
  roleRequirements.sort(compareStrings);
  surfaceRequirements.sort((left, right) => compareTuples(surfaceTuple(left), surfaceTuple(right)));
  edges.sort((left, right) => compareTuples(edgeTuple(left), edgeTuple(right)));
  const resourceRequirementIdentities = new Map<string, NormalizedResourceRequirementIdentity>();
  for (const edge of edges) {
    if (edge.kind !== "plugin.resource" && edge.kind !== "process.resource") continue;
    const key = tupleKey(resourceTuple(edge.resource));
    if (!resourceRequirementIdentities.has(key)) {
      resourceRequirementIdentities.set(key, edge.resource);
    }
  }
  const sortedResourceRequirements = [...resourceRequirementIdentities.values()].sort(
    (left, right) => compareTuples(resourceTuple(left), resourceTuple(right))
  );

  const topology = recursivelyCopyAndFreeze({
    identity: {
      app: entrypoint.identity.app,
      process: entrypoint.identity.process,
      entrypoint: entrypoint.identity.entrypoint,
      deployment: entrypoint.identity.deployment,
      source: entrypoint.identity.source,
    },
    profileId,
    pluginIdentities,
    roleRequirements,
    surfaceRequirements,
    resourceRequirementIdentities: sortedResourceRequirements,
    edges,
  });
  return { topology, pluginRoots };
}

/** Derives the selected process's topology-only artifact. */
export function deriveNormalizedRuntimeTopology(
  input: RuntimeTopologyInput
): NormalizedRuntimeTopology {
  return resolveRuntimeTopology(input).topology;
}
