import type { CompiledSurfacePlan } from "../../../compiler/src/compiled-process-plan";
import { readExecutionProjection } from "../../../definition/src/execution";
import type { LocalMountPayload } from "../local-mount";
import type { SurfaceAdapter } from "../surface-adapter";

export function createLocalAdapter(input: {
  readonly harness: string;
}): SurfaceAdapter<CompiledSurfacePlan, LocalMountPayload> {
  return Object.freeze<SurfaceAdapter<CompiledSurfacePlan, LocalMountPayload>>({
    role: "server",
    surface: "server/local",
    harness: input.harness,
    lower({ plan, executionRegistry, local }) {
      const [ref] = plan.executionDescriptorRefs;
      if (
        !local ||
        plan.role !== "server" ||
        plan.surface !== "server/local" ||
        plan.executionDescriptorRefs.length !== 1 ||
        ref?.boundary !== "plugin.server-local" ||
        ref.ownerId !== plan.pluginOwnerId
      )
        throw new TypeError("A local trigger requires its selected handler.");
      const boundary = executionRegistry.get(ref);
      const projection = readExecutionProjection(boundary.descriptor);
      if (projection?.kind !== "server.local")
        throw new TypeError("A local handler requires its own subscription.");
      return Object.freeze({
        payload: local(boundary, projection.subscribe),
        payloadSchemas: Object.freeze([]),
        findings: Object.freeze([]),
        observations: Object.freeze([
          Object.freeze({
            kind: "surface.lowered" as const,
            surfacePlanId: plan.surfacePlanId,
            executionIds: Object.freeze([ref.executionId]),
          }),
        ]),
      });
    },
  });
}
