import type { CompiledSurfacePlan } from "../../../compiler/src/compiled-process-plan";
import { desktopMenubar } from "../../../definition/src/desktop";
import { pluginOwnerId } from "../../../derivation/src/identity-policy";
import type { SurfaceAdapter } from "../surface-adapter";

export interface DesktopMenubarPayload {
  readonly kind: "desktop/menubar";
  readonly action: "open";
}

/** Check the compiled occurrence before acquisition and again at the lowering boundary. */
export function assertDesktopMenubarPlan(plan: CompiledSurfacePlan): void {
  if (
    plan.role !== desktopMenubar.role ||
    plan.surface !== desktopMenubar.surface ||
    plan.capability !== desktopMenubar.capability ||
    plan.instance !== undefined ||
    plan.pluginOwnerId !== pluginOwnerId({ pluginId: desktopMenubar.id }) ||
    plan.serviceBindings.length ||
    plan.resources.length ||
    plan.workflowDispatcherIds.length ||
    plan.executionDescriptorRefs.length ||
    plan.webRouteModuleRefs.length
  )
    throw new TypeError("Select the stock desktopMenubar without additional bindings or actions.");
}

export function createDesktopMenubarAdapter(input: {
  readonly harness: string;
}): SurfaceAdapter<CompiledSurfacePlan, DesktopMenubarPayload> {
  return Object.freeze<SurfaceAdapter<CompiledSurfacePlan, DesktopMenubarPayload>>({
    role: desktopMenubar.role,
    surface: desktopMenubar.surface,
    harness: input.harness,
    lower({ plan }) {
      assertDesktopMenubarPlan(plan);
      return Object.freeze({
        payload: Object.freeze({ kind: desktopMenubar.surface, action: desktopMenubar.capability }),
        payloadSchemas: Object.freeze([]),
        findings: Object.freeze([]),
        observations: Object.freeze([
          Object.freeze({
            kind: "surface.lowered",
            surfacePlanId: plan.surfacePlanId,
            executionIds: Object.freeze([]),
          }),
        ]),
      });
    },
  });
}
