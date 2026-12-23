import { orderBootgraph } from "../../../runtime/bootgraph/src/bootgraph";
import { compileRuntimePlan } from "../../../runtime/compiler/src/compile-runtime-plan";
import type { Entrypoint } from "../../../runtime/definition/src/app";
import type { RuntimeObservationRecord } from "../../../runtime/definition/src/observation";
import { deriveRuntimeArtifacts } from "../../../runtime/derivation/src/derive-runtime-artifacts";
import {
  type NativeStopPolicy,
  validateFinalizationPolicy,
} from "../../../runtime/mounting/src/finalization";
import { type MountedProcess, mountProcess } from "../../../runtime/mounting/src/mount-process";
import type { RuntimeCatalog } from "../../../runtime/observation/src/catalog";
import { createRuntimeObservation } from "../../../runtime/observation/src/collector";
import {
  type RuntimeTelemetry,
  type RuntimeTelemetrySink,
} from "../../../runtime/observation/src/telemetry";
import { createProcessRuntime } from "../../../runtime/process-runtime/src/create-process-runtime";
import type { RuntimeSourceInput } from "../../../runtime/substrate/effect/src/config";
import { provisionProcess } from "../../../runtime/substrate/effect/src/provision-process";
import { type NativeIntegration, resolveIntegrations } from "./integrations";
import { selectedObservationSeed } from "./observation";
import { PendingStartup } from "./startup";

export interface StartAppOptions {
  /** Cancel pending startup. After activation the returned handle owns stop. */
  readonly signal?: AbortSignal;
  readonly sources: RuntimeSourceInput;
  readonly integrations: readonly NativeIntegration[];
  readonly finalization: NativeStopPolicy;
  readonly observation?: {
    readonly historyLimit?: number;
    readonly sink?: RuntimeTelemetrySink;
  };
}

export interface StartedProcess extends MountedProcess {
  catalog(): RuntimeCatalog;
  readonly telemetry: RuntimeTelemetry;
}

/** One terminal composition of the exact selected process, never a whole-app controller. */
export async function startApp(
  entrypoint: Entrypoint,
  options: StartAppOptions
): Promise<StartedProcess> {
  const startup = new PendingStartup(options.signal);
  try {
    startup.checkpoint();
    const finalization = validateFinalizationPolicy(options.finalization);
    const derivation = deriveRuntimeArtifacts({ entrypoint, profileId: entrypoint.profile.id });
    const compilation = compileRuntimePlan({ derivation });
    const bootgraph = orderBootgraph(compilation.plan.bootgraphInput);
    const { assignments, harnesses } = resolveIntegrations(compilation.plan, options.integrations);
    const observation = createRuntimeObservation({
      seed: selectedObservationSeed(compilation.plan),
      historyLimit: options.observation?.historyLimit,
      sink: options.observation?.sink,
    });
    function publish(kind: string, phase: RuntimeObservationRecord["phase"]): void {
      observation.port.publish({
        kind,
        phase,
        boundary: "sdk.startApp",
        correlationId: entrypoint.identity.process,
        payload: { identity: entrypoint.identity },
      });
    }
    const provisioned = await provisionProcess({
      startup,
      compilation,
      // Provider acquisition and release both sit outside the native transport's scope.
      logToStderr: compilation.plan.surfaces.some(({ surface }) => surface === "server/mcp"),
      bootgraph,
      sources: options.sources,
      observation: observation.port,
    });
    publish("provisioning.ready", "provisioning");
    const runtime = await createProcessRuntime({
      startup,
      compilation,
      provisioned,
      descriptorTable: derivation.executionDescriptorTable,
      webRouteModuleTable: derivation.webRouteModuleTable,
      observation: observation.port,
    });
    publish("binding.ready", "provisioning");
    const process = await Promise.resolve()
      .then(() => {
        startup.checkpoint();
        return runtime.prepareMounts({ launchIdentity: entrypoint.identity, assignments });
      })
      .catch(async (error: unknown) => {
        startup.failed(error);
        try {
          await runtime.stop();
        } catch {
          startup.failed();
        }
        throw error;
      });
    publish("adapters.ready", "mounting");
    const mounted = await mountProcess({
      startup,
      process,
      harnesses,
      finalization,
      observation: observation.port,
    });
    return Object.freeze({
      ...mounted,
      catalog: observation.snapshot,
      telemetry: observation.telemetry,
    });
  } catch (error) {
    throw startup.outcome(error);
  }
}
