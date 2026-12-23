import type { RuntimeProvider } from "../../definition/src/provider";
import type { ServiceRuntimeExport } from "../../definition/src/service";
import type { ProviderSelection } from "../../derivation/src/normalized-authoring-graph";
import type { ServiceBindingPlan } from "../../derivation/src/service-binding-plan";

export const executionTableCarrier = Symbol("habitat.compilation.execution-table");
export const resourceReferenceCarrier = Symbol("habitat.compilation.resource-references");
export const serverSourceCarrier = Symbol("habitat.compilation.server-sources");
export const asyncSourceCarrier = Symbol("habitat.compilation.async-sources");
export const workflowAdmissionCarrier = Symbol("habitat.compilation.workflow-admissions");

/** Opaque cold handoffs do not make optional native hosts a dependency of plan consumers. */
export interface RuntimeCompilationReferenceTable {
  readonly kind: "runtime.compilation-reference-table";
  readonly [executionTableCarrier]: unknown;
  readonly [resourceReferenceCarrier]: unknown;
  readonly [serverSourceCarrier]: unknown;
  readonly [asyncSourceCarrier]: unknown;
  readonly [workflowAdmissionCarrier]: unknown;

  getProvider(selectionId: ProviderSelection["selectionId"]): RuntimeProvider;
  getService(bindingId: ServiceBindingPlan["bindingId"]): ServiceRuntimeExport;

  providerEntries(): readonly (readonly [ProviderSelection["selectionId"], RuntimeProvider])[];
  serviceEntries(): readonly (readonly [ServiceBindingPlan["bindingId"], ServiceRuntimeExport])[];
}
