import type { CompiledSurfacePlan } from "../../../compiler/src/compiled-process-plan";
import type { McpMountPayload } from "../mcp-payload";
import type { SurfaceAdapter } from "../surface-adapter";

export function createMcpAdapter(input: {
  readonly harness: string;
}): SurfaceAdapter<CompiledSurfacePlan, McpMountPayload> {
  return Object.freeze<SurfaceAdapter<CompiledSurfacePlan, McpMountPayload>>({
    role: "server",
    surface: "server/mcp",
    harness: input.harness,
    lower({ plan, nativeMcp }) {
      if (
        plan.role !== "server" ||
        plan.surface !== "server/mcp" ||
        nativeMcp?.plan !== plan ||
        nativeMcp.payload.kind !== "server/mcp"
      )
        throw new TypeError("Native MCP lowering requires its exact selected source.");
      return Object.freeze({
        payload: nativeMcp.payload,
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
