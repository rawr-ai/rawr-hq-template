import { type RuntimeCompilationResult } from "../../compiler/src/compile-runtime-plan";
import {
  type CompiledServiceBindingPlan,
  type CompiledSurfacePlan,
} from "../../compiler/src/compiled-process-plan";
import {
  assertCompiledExecutionTable,
  readRuntimeCompilationAsyncSources,
  readRuntimeCompilationServerSources,
  readRuntimeCompilationWorkflowAdmissions,
} from "../../compiler/src/runtime-compilation-reference-table";
import type { RuntimeObservationPort } from "../../definition/src/observation";
import type {
  ConstructionBoundServiceClient,
  ServiceConstructorInput,
  ServiceDefinition,
  ServiceRuntimeExport,
} from "../../definition/src/service";
import { type BoundClientOf, readServiceExport } from "../../definition/src/service";
import type { StartupPort } from "../../definition/src/startup";
import type { ExecutionDescriptorTable } from "../../derivation/src/derive-execution-descriptor-table";
import type { WebRouteModuleTable } from "../../derivation/src/web-route-module-table";
import {
  type ProvisionedProcess,
  readProvisionedProcessHandoff,
} from "../../substrate/effect/src/provisioned-process";
import { createInngestFunctionBundle } from "./async-function-bundle";
import { createExecutionRegistry, type ExecutionRegistry } from "./execution-registry";
import { createProcessExecutionRuntime, type ProcessExecutionRuntime } from "./execution-runtime";
import { type Continuation, createInvocationTracker } from "./invocation-tracker";
import { createLocalLifetime, createLocalMount } from "./local-mount";
import { createMcpMountPayload } from "./mcp-payload";
import {
  createMountPreparation,
  type MountReadyProcess,
  type PrepareMountsInput,
} from "./mount-ready-process";
import { createRuntimeAccess, type RuntimeAccess } from "./runtime-access";
import { createNativeServerRequestAssembly } from "./server-request";
import { createServiceBindingCache } from "./service-binding-cache";
import { createServiceClientAssembly } from "./service-client-assembly";
import type { AdapterLoweringResult, SurfaceAdapter } from "./surface-adapter";
import { createSurfaceCapabilities } from "./surface-capabilities";
import { createWorkflowDispatcherBindings } from "./workflow-dispatcher";

export interface ProcessRuntime {
  readonly kind: "runtime.process";
  readonly access: RuntimeAccess;
  readonly registry: ExecutionRegistry;
  readonly execution: ProcessExecutionRuntime;
  binding<S extends ServiceRuntimeExport>(bindingId: string, service: S): BoundClientOf<S>;
  lower<T>(
    surface: CompiledSurfacePlan,
    adapter: SurfaceAdapter<CompiledSurfacePlan, T>
  ): AdapterLoweringResult<T>;
  prepareMounts<T>(input: PrepareMountsInput<T>): MountReadyProcess<T>;
  stop(): Promise<void>;
}

export interface CreateProcessRuntimeInput {
  readonly startup?: StartupPort;
  readonly compilation: RuntimeCompilationResult;
  readonly provisioned: ProvisionedProcess;
  readonly descriptorTable: ExecutionDescriptorTable;
  readonly webRouteModuleTable?: WebRouteModuleTable;
  readonly semanticAdapters?: ReadonlyMap<string, unknown>;
  readonly observation?: RuntimeObservationPort;
}

export async function createProcessRuntime(
  input: CreateProcessRuntimeInput
): Promise<ProcessRuntime> {
  const handoff = readProvisionedProcessHandoff(input.provisioned);
  if (handoff.compilation !== input.compilation)
    throw new TypeError("Process runtime requires its exact provisioned compilation.");
  // Only the matching, first assembly assumes cleanup responsibility, including failed assembly.
  handoff.claim();
  const admission = createInvocationTracker();
  const cache = createServiceBindingCache();
  const clients = createServiceClientAssembly(admission);
  let local: ReturnType<typeof createLocalLifetime> | undefined;
  function closeAdmission() {
    const drain = admission.closeAndDrain();
    // A sibling may be waiting on a lock held by a local pass. Signal before any joins.
    local?.close();
    return drain;
  }
  let stopping: Promise<void> | undefined;
  function stop(): Promise<void> {
    stopping ??= closeAdmission().then(() => input.provisioned.managedRuntime.dispose());
    return stopping;
  }

  try {
    input.startup?.checkpoint();
    const { plan, references } = input.compilation;
    assertCompiledExecutionTable(references, input.descriptorTable);
    const serverSources = new Map(readRuntimeCompilationServerSources(references));
    const asyncSources = new Map(readRuntimeCompilationAsyncSources(references));
    const workflowDispatchers = createWorkflowDispatcherBindings({
      admissions: readRuntimeCompilationWorkflowAdmissions(references),
      values: handoff.values,
      admission,
    });
    const registry = createExecutionRegistry({
      processId: plan.identity.process,
      registryInput: plan.executionRegistryInput,
      executionPlans: plan.executionPlans,
      descriptorTable: input.descriptorTable,
      assertOpen: (continuation) =>
        admission.assertAdmission(continuation ?? admission.captureContinuation()),
    });
    const bindings = new Map(plan.serviceBindings.map((binding) => [binding.bindingId, binding]));
    const requirements = new Map(
      plan.resourceRequirements.map((requirement) => [requirement.requirementId, requirement])
    );

    function construct(binding: CompiledServiceBindingPlan): ConstructionBoundServiceClient {
      return cache.getOrCreate({
        key: { identity: plan.identity, profileId: plan.profileId, bindingId: binding.bindingId },
        plan: binding,
        create() {
          const service = readServiceExport(references.getService(binding.bindingId));
          if (service.definition.id !== binding.serviceId)
            throw new TypeError("Service export and compiled binding disagree.");
          const entries: [string, unknown][] = [];
          for (const resource of binding.resources) {
            const requirement = requirements.get(resource.requirementId);
            if (
              requirement?.owner.kind !== "service" ||
              requirement.owner.serviceId !== binding.serviceId
            ) {
              throw new TypeError("Compiled resource dependency belongs to another service.");
            }
            const declaration = service.definition.deps[requirement.owner.localName];
            if (
              declaration?.kind !== "service.dependency.resource" ||
              references.getProvider(resource.selectionId).provides.id !== declaration.resource.id
            ) {
              throw new TypeError("Compiled resource dependency and service export disagree.");
            }
            entries.push([requirement.owner.localName, handoff.values.get(resource.selectionId)]);
          }
          for (const dependency of binding.serviceDependencies) {
            const declaration = service.definition.deps[dependency.localName];
            const child = bindings.get(dependency.bindingId);
            if (
              declaration?.kind !== "service.dependency.service" ||
              child === undefined ||
              references.getService(child.bindingId) !== declaration.service
            ) {
              throw new TypeError("Compiled named dependency and service export disagree.");
            }
            entries.push([dependency.localName, construct(child)]);
          }
          for (const dependency of binding.semanticDependencies) {
            const declaration = service.definition.deps[dependency.localName];
            if (
              declaration?.kind !== "service.dependency.semantic" ||
              declaration.adapterId !== dependency.adapterId ||
              input.semanticAdapters?.has(dependency.adapterId) !== true
            ) {
              throw new TypeError("A declared semantic adapter is not ready.");
            }
            entries.push([dependency.localName, input.semanticAdapters.get(dependency.adapterId)]);
          }
          const deps = Object.freeze(Object.fromEntries(entries));
          if (
            new Set(entries.map(([name]) => name)).size !== entries.length ||
            Object.keys(service.definition.deps).length !== entries.length
          ) {
            throw new TypeError("Compiled service dependencies are incomplete or duplicated.");
          }
          // The exact schemas were preflighted before acquisition; this table erases their generic lanes.
          const constructorInput = {
            clients,
            deps,
            ...handoff.config.service(binding.bindingId),
          } as ServiceConstructorInput<ServiceDefinition>;
          const client = service.construct(constructorInput);
          if (
            client.kind !== "service.client.construction-bound" ||
            client.serviceId !== binding.serviceId ||
            typeof client.withInvocation !== "function"
          ) {
            throw new TypeError("Service constructor returned a mismatched callable boundary.");
          }
          return Object.freeze({
            kind: "service.client.construction-bound",
            serviceId: binding.serviceId,
            withInvocation(invocationInput: { readonly invocation?: unknown }) {
              admission.assertAdmission(admission.captureContinuation());
              const schema = service.definition.invocation;
              if (schema === undefined) {
                if (invocationInput.invocation !== undefined)
                  throw new TypeError("Service has no invocation lane.");
                return client.withInvocation({ invocation: undefined });
              }
              const validated = schema.validate(invocationInput.invocation);
              if (!validated.success)
                throw new TypeError("Service invocation failed its owning schema.");
              return client.withInvocation({ invocation: invocationInput.invocation });
            },
          });
        },
      });
    }

    const bound = new Map(
      plan.serviceBindings.map((binding) => [binding.bindingId, construct(binding)])
    );
    const executionAssembly = createProcessExecutionRuntime({
      ...input,
      registry,
      admission,
      surfaceCapabilities: (surface, continuation) =>
        createSurfaceCapabilities({
          compilation: input.compilation,
          surface,
          bindings: bound,
          values: handoff.values,
          admission,
          continuation,
        }),
    });
    const execution = executionAssembly.runtime;
    const access = createRuntimeAccess(input.compilation, input.provisioned, () => {
      // Native stop may still need ready values after executable admission closes.
      if (stopping !== undefined) throw new TypeError("Process resource access is closed.");
    });
    function lower<T>(
      surface: CompiledSurfacePlan,
      adapter: SurfaceAdapter<CompiledSurfacePlan, T>
    ): AdapterLoweringResult<T> {
      admission.assertOpen();
      if (
        !plan.surfaces.includes(surface) ||
        adapter.role !== surface.role ||
        adapter.surface !== surface.surface ||
        adapter.harness.length === 0
      )
        throw new TypeError(
          "Adapter requires an exact selected compiled surface and matching identity."
        );
      const roleAccess = access.roles.get(surface.role);
      if (roleAccess === undefined) throw new TypeError("Adapter role is not selected.");
      const selectedCapabilities = (continuation?: Continuation) =>
        createSurfaceCapabilities({
          compilation: input.compilation,
          surface,
          bindings: bound,
          values: handoff.values,
          admission,
          continuation,
        });
      const capabilities = selectedCapabilities();
      const serverSource = serverSources.get(surface.surfacePlanId);
      const asyncSource = asyncSources.get(surface.surfacePlanId);
      return adapter.lower({
        plan: surface,
        processAccess: access.process,
        roleAccess,
        serviceBindings: capabilities.clients,
        resources: capabilities.resources,
        executionRegistry: registry,
        executionRuntime: execution,
        ...(surface.surface === "server/local"
          ? {
              local: createLocalMount({
                lifetime: (local ??= createLocalLifetime()),
                admission,
                managedRuntime: input.provisioned.managedRuntime,
                resources: (lease) => selectedCapabilities(lease).resources,
                execution,
              }),
            }
          : {}),
        ...(input.webRouteModuleTable === undefined
          ? {}
          : { webRouteModuleTable: input.webRouteModuleTable }),
        ...(asyncSource === undefined
          ? {}
          : {
              nativeAsync: {
                bundle: () =>
                  createInngestFunctionBundle({
                    appId: plan.identity.app,
                    processId: plan.identity.process,
                    source: asyncSource,
                    registry,
                    admission,
                    execution: executionAssembly,
                  }),
              },
            }),
        ...(serverSource === undefined
          ? {}
          : serverSource.kind === "server/mcp"
            ? {
                nativeMcp: {
                  plan: surface,
                  payload: createMcpMountPayload({
                    source: serverSource,
                    clients: capabilities.clients,
                    resources: (continuation) => selectedCapabilities(continuation).resources,
                    admission,
                    managedRuntime: input.provisioned.managedRuntime,
                  }),
                },
              }
            : {
                nativeServer: {
                  source: serverSource,
                  requests: createNativeServerRequestAssembly({
                    runSocket: input.provisioned.managedRuntime.runExit,
                    identity: plan.identity,
                    surface,
                    admission,
                    capabilities: (continuation) => ({
                      ...selectedCapabilities(continuation),
                      workflows: workflowDispatchers(surface.surfacePlanId, continuation),
                    }),
                    observation: input.observation,
                  }),
                },
              }),
      });
    }
    const prepareMounts = createMountPreparation({
      plan,
      processAccess: access.process,
      hasSelection: handoff.values.has,
      requiresHealth: (selectionId) =>
        references.getProvider(selectionId).health?.required === true,
      assertOpen: admission.assertOpen,
      lower,
      activate: () => local?.activate(),
      closeAdmission: () => {
        void closeAdmission();
      },
      stop,
    });
    return Object.freeze({
      kind: "runtime.process",
      access,
      registry,
      execution,
      lower,
      prepareMounts,
      binding<S extends ServiceRuntimeExport>(bindingId: string, service: S): BoundClientOf<S> {
        admission.assertOpen();
        const client = bound.get(bindingId);
        if (client === undefined || references.getService(bindingId) !== service)
          throw new TypeError("Service binding is outside this process.");
        return client as BoundClientOf<S>;
      },
      stop,
    });
  } catch (error) {
    input.startup?.failed(error);
    try {
      await stop();
    } catch {
      input.startup?.failed();
    }
    throw error;
  }
}
