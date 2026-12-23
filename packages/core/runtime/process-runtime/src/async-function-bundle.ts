import type { AsyncStepMembership } from "../../definition/src/async-context";
import type {
  RuntimeAsyncDeclarationSource,
  RuntimeAsyncSource,
} from "../../derivation/src/async-source";
import { asyncPayloadTypeId, type InngestMountPayload } from "./async-payload";
import type { CompiledExecutableBoundary, ExecutionRegistry } from "./execution-registry";
import type { ProcessExecutionAssembly } from "./execution-runtime";
import type { InvocationTracker } from "./invocation-tracker";

interface BundleInput {
  readonly appId: string;
  readonly processId: string;
  readonly source: RuntimeAsyncSource;
  readonly registry: ExecutionRegistry;
  readonly admission: InvocationTracker;
  readonly execution: ProcessExecutionAssembly;
}

type Step = AsyncStepMembership[number];
type Boundary = CompiledExecutableBoundary<unknown, unknown, unknown, unknown>;

export interface InngestRegistration {
  readonly declaration: RuntimeAsyncDeclarationSource;
  readonly boundaries: ReadonlyMap<Step, Boundary>;
  readonly execution: ProcessExecutionAssembly;
}

interface Bundle {
  readonly admission: InvocationTracker;
  readonly registrations: readonly InngestRegistration[];
  claimed: boolean;
}

// Only the frozen identity travels through mounting. A copy has no process state.
const owned = new WeakMap<InngestMountPayload, Bundle>();

export function createInngestFunctionBundle(input: BundleInput): InngestMountPayload {
  const { appId, processId, source, registry, admission, execution } = input;
  const functionIds = Object.freeze(source.declarations.map((declaration) => declaration.id));
  if (new Set(functionIds).size !== functionIds.length)
    throw new TypeError("A native Inngest bundle contains duplicate function ids.");
  const payload = Object.freeze({
    kind: "harness.inngest.function-bundle",
    [asyncPayloadTypeId]: true,
    appId,
    processId,
    functionIds,
  } as const);
  const registrations: InngestRegistration[] = source.declarations.map((declaration) => ({
    declaration,
    execution,
    boundaries: new Map(
      declaration.descriptorReferences.map(([descriptor, ref]) => [
        descriptor,
        registry.get<unknown, unknown, unknown, unknown>(ref),
      ])
    ),
  }));
  owned.set(payload, { admission, registrations, claimed: false });
  return payload;
}

function owner(payload: InngestMountPayload): Bundle {
  const bundle = owned.get(payload);
  if (!bundle)
    throw new TypeError("Inngest mounting requires an exact process-owned function bundle.");
  return bundle;
}

export function readInngestFunctionBundle(payload: InngestMountPayload): InngestMountPayload {
  owner(payload);
  return payload;
}

// Reserve every selected function together before native loading yields.
export function claimInngestFunctionBundles(payloads: readonly InngestMountPayload[]) {
  const bundles = payloads.map(owner);
  const first = bundles[0];
  if (!first) throw new TypeError("An Inngest cohort requires a selected bundle.");
  const { admission } = first;
  admission.assertOpen();
  const ids = new Set<string>();
  for (const bundle of bundles) {
    if (bundle.admission !== admission || bundle.claimed)
      throw new TypeError("Inngest requires unclaimed bundles from one exact process.");
    for (const { declaration } of bundle.registrations) {
      const { id } = declaration;
      if (ids.has(id)) throw new TypeError("Selected Inngest functions have duplicate native ids.");
      ids.add(id);
    }
  }
  for (const bundle of bundles) bundle.claimed = true;
  return { admission, registrations: bundles.flatMap((bundle) => bundle.registrations) };
}
