import type { AppRole, RuntimeLaunchIdentity } from "../../definition/src/app";
import type { EffectExecutionPolicy } from "../../definition/src/execution";
import type { RuntimeProvider } from "../../definition/src/provider";
import type { ResourceRequirement } from "../../definition/src/resource";
import type { ServiceRuntimeExport } from "../../definition/src/service";
import type { RuntimeAsyncSource } from "./async-source";
import { handoffCarrier, type RuntimeDerivationHandoffCarrier } from "./derivation-carrier";
import type { RuntimeDerivationResult } from "./derive-runtime-artifacts";
import type { ExecutionDescriptorRef } from "./execution-descriptor-ref";
import type { NormalizedAuthoringGraph } from "./normalized-authoring-graph";
import type { RuntimeServerSource } from "./server-source";
import type { RuntimeWorkflowAdmissionEntries } from "./workflow-admission-source";

/** Exact cold references travel beside inspectable data, never inside it. */
export interface RuntimeDerivationHandoff {
  readonly graph: NormalizedAuthoringGraph;
  readonly executionDescriptorTable: RuntimeDerivationResult["executionDescriptorTable"];
  readonly identity: RuntimeLaunchIdentity;
  readonly profileId: string;
  readonly roles: readonly AppRole[];
  readonly harnessIds: readonly string[];
  readonly providers: readonly (readonly [string, RuntimeProvider])[];
  readonly services: readonly (readonly [string, ServiceRuntimeExport])[];
  readonly resourceBindings: readonly (readonly [string, string])[];
  readonly resourceReferences: readonly (readonly [string, ResourceRequirement])[];
  readonly serverSources: readonly (readonly [string, RuntimeServerSource])[];
  readonly asyncSources: readonly (readonly [string, RuntimeAsyncSource])[];
  readonly workflowAdmissions: RuntimeWorkflowAdmissionEntries;
  readonly executionPolicies: readonly (readonly [ExecutionDescriptorRef, EffectExecutionPolicy])[];
}

type RuntimeDerivationFields = Omit<RuntimeDerivationResult, keyof RuntimeDerivationHandoffCarrier>;

function hasHandoff(
  result: RuntimeDerivationFields
): result is RuntimeDerivationFields & { readonly [handoffCarrier]: RuntimeDerivationHandoff } {
  return Object.hasOwn(result, handoffCarrier);
}

export function readRuntimeDerivationHandoff(
  result: RuntimeDerivationResult
): RuntimeDerivationHandoff {
  if (!hasHandoff(result))
    throw new TypeError("Executable compilation requires a derived handoff.");
  const handoff = result[handoffCarrier];
  if (handoff.graph !== result.graph || result.graph.topology !== result.topology) {
    throw new TypeError("The derivation handoff does not match its inspectable graph.");
  }
  if (handoff.executionDescriptorTable !== result.executionDescriptorTable)
    throw new TypeError("The derivation handoff lost its execution descriptor table.");
  return handoff;
}

export function attachRuntimeDerivationHandoff(
  result: RuntimeDerivationFields,
  handoff: RuntimeDerivationHandoff
): RuntimeDerivationResult {
  Object.defineProperty(result, handoffCarrier, {
    value: Object.freeze(handoff),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  if (!hasHandoff(result)) throw new TypeError("The derivation handoff could not be attached.");
  return Object.freeze(result);
}
