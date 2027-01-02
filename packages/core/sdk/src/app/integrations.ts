import type { CompiledProcessPlan } from "../../../runtime/compiler/src/compiled-process-plan";
import type { AppRole } from "../../../runtime/definition/src/app";
import type {
  HarnessDescriptor,
  HarnessMountInput,
  NativeHarnessHandle,
} from "../../../runtime/harnesses/src/harness-descriptor";
import {
  createAgentToolsAdapter,
  type LoweredAgentTool,
} from "../../../runtime/process-runtime/src/adapters/agent-tools";
import {
  createDesktopBackgroundAdapter,
  type LoweredDesktopBackground,
} from "../../../runtime/process-runtime/src/adapters/desktop-background";
import {
  assertDesktopMenubarPlan,
  createDesktopMenubarAdapter,
  type DesktopMenubarPayload,
} from "../../../runtime/process-runtime/src/adapters/desktop-menubar";
import {
  createElysiaApiAdapter,
  createElysiaInternalAdapter,
  type ElysiaRoutePayload,
} from "../../../runtime/process-runtime/src/adapters/elysia";
import {
  createInngestConsumerAdapter,
  createInngestScheduleAdapter,
  createInngestWorkflowAdapter,
} from "../../../runtime/process-runtime/src/adapters/inngest";
import { createLocalAdapter } from "../../../runtime/process-runtime/src/adapters/local";
import { createMcpAdapter } from "../../../runtime/process-runtime/src/adapters/mcp";
import {
  createOclifAdapter,
  type LoweredCliCommand,
} from "../../../runtime/process-runtime/src/adapters/oclif";
import {
  createWebAdapter,
  type WebHostPayload,
} from "../../../runtime/process-runtime/src/adapters/web";
import type { InngestMountPayload } from "../../../runtime/process-runtime/src/async-payload";
import type { LocalMountPayload } from "../../../runtime/process-runtime/src/local-mount";
import type { McpMountPayload } from "../../../runtime/process-runtime/src/mcp-payload";
import type {
  MountReadySurfaceRuntimeRecord,
  SurfaceMountAssignment,
} from "../../../runtime/process-runtime/src/mount-ready-process";

export type AgentToolMountRecord = MountReadySurfaceRuntimeRecord<readonly LoweredAgentTool[]>;
export type CliCommandMountRecord = MountReadySurfaceRuntimeRecord<readonly LoweredCliCommand[]>;
export type ServerMountRecord = MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>;
export type LocalMountRecord = MountReadySurfaceRuntimeRecord<LocalMountPayload>;
export type McpMountRecord = MountReadySurfaceRuntimeRecord<McpMountPayload>;
export type AsyncMountRecord = MountReadySurfaceRuntimeRecord<InngestMountPayload>;
export type WebMountRecord = MountReadySurfaceRuntimeRecord<WebHostPayload>;
export type DesktopBackgroundMountRecord = MountReadySurfaceRuntimeRecord<
  readonly LoweredDesktopBackground[]
>;
export type DesktopMenubarMountRecord = MountReadySurfaceRuntimeRecord<DesktopMenubarPayload>;

/** Function-property variance protects the externally authored payload consumer. */
export type NativeIntegrationHarness<T> = Omit<HarnessDescriptor<T>, "mount"> & {
  readonly mount: (input: HarnessMountInput<T>) => Promise<NativeHarnessHandle>;
};

export type NativeIntegration =
  | {
      readonly surface: "cli/commands";
      readonly harness: NativeIntegrationHarness<CliCommandMountRecord>;
    }
  | {
      readonly surface: "agent/tools";
      readonly harness: NativeIntegrationHarness<AgentToolMountRecord>;
    }
  | {
      readonly surface: "desktop/background";
      readonly harness: NativeIntegrationHarness<DesktopBackgroundMountRecord>;
    }
  | {
      readonly surface: "desktop/menubar";
      readonly harness: NativeIntegrationHarness<DesktopMenubarMountRecord>;
    }
  | {
      readonly surface: "server/api" | "server/internal";
      readonly harness: NativeIntegrationHarness<ServerMountRecord>;
    }
  | {
      readonly surface: "server/local";
      readonly harness: NativeIntegrationHarness<LocalMountRecord>;
    }
  | {
      readonly surface: "server/mcp";
      readonly harness: NativeIntegrationHarness<McpMountRecord>;
    }
  | {
      readonly surface: "async/workflow" | "async/schedule" | "async/consumer";
      readonly harness: NativeIntegrationHarness<AsyncMountRecord>;
    }
  | {
      readonly surface: "web/app";
      readonly harness: NativeIntegrationHarness<WebMountRecord>;
    }
  | { readonly surface: "none"; readonly harness: NativeIntegrationHarness<never> };

type Payload =
  | readonly (LoweredAgentTool | LoweredDesktopBackground | LoweredCliCommand)[]
  | DesktopMenubarPayload
  | ElysiaRoutePayload
  | LocalMountPayload
  | McpMountPayload
  | InngestMountPayload
  | WebHostPayload;
type Descriptor = HarnessDescriptor<MountReadySurfaceRuntimeRecord<Payload>>;

const adapters = {
  "agent/tools": createAgentToolsAdapter,
  "cli/commands": createOclifAdapter,
  "desktop/background": createDesktopBackgroundAdapter,
  "desktop/menubar": createDesktopMenubarAdapter,
  "server/api": createElysiaApiAdapter,
  "server/internal": createElysiaInternalAdapter,
  "server/mcp": createMcpAdapter,
  "server/local": createLocalAdapter,
  "async/workflow": createInngestWorkflowAdapter,
  "async/schedule": createInngestScheduleAdapter,
  "async/consumer": createInngestConsumerAdapter,
  "web/app": createWebAdapter,
} as const;

/** Resolve the selected IDs before any provider or native host can run. */
export function resolveIntegrations(
  plan: CompiledProcessPlan,
  integrations: readonly NativeIntegration[]
): {
  readonly assignments: readonly SurfaceMountAssignment<Payload>[];
  readonly harnesses: readonly Descriptor[];
} {
  if (!Array.isArray(integrations)) throw new TypeError("Native integrations must be explicit.");
  const menus = plan.surfaces.filter((item) => item.surface === "desktop/menubar");
  if (menus.length > 1) throw new TypeError("Select exactly one desktop/menubar contribution.");
  const menu = menus[0];
  if (menu) {
    assertDesktopMenubarPlan(menu);
    if (!plan.surfaces.some((item) => item.surface === "web/app" && item.role === "web"))
      throw new TypeError("The desktop menu requires a selected web/app surface.");
  }
  const selected = new Set(plan.harnesses.map(({ harnessId }) => harnessId));
  const descriptors = new Map<string, Descriptor>();
  const identities = new Map<string, NativeIntegration["harness"]>();
  const pairs = new Map<string, Set<string>>();
  const covered = new Set<string>();
  const assignments: SurfaceMountAssignment<Payload>[] = [];
  for (const registration of integrations) {
    const { surface, harness }: NativeIntegration = registration;
    if (
      harness === null ||
      typeof harness !== "object" ||
      !selected.has(harness.id) ||
      typeof harness.mount !== "function" ||
      !Array.isArray(harness.roles) ||
      !Array.isArray(harness.surfaces) ||
      harness.roles.some(
        (role: AppRole) => !["agent", "desktop", "server", "async", "web", "cli"].includes(role)
      ) ||
      !harness.roles.some((role: AppRole) => plan.roles.includes(role)) ||
      new Set(harness.roles).size !== harness.roles.length ||
      new Set(harness.surfaces).size !== harness.surfaces.length ||
      typeof surface !== "string" ||
      (surface !== "none" && !Object.hasOwn(adapters, surface))
    )
      throw new TypeError("Native integration does not match the selected process.");
    const previous = identities.get(harness.id);
    if (previous !== undefined && previous !== harness)
      throw new TypeError("A harness ID has conflicting native descriptors.");
    const surfaces = pairs.get(harness.id) ?? new Set<string>();
    if (surfaces.has(surface)) throw new TypeError("Native integration is duplicated.");
    surfaces.add(surface);
    pairs.set(harness.id, surfaces);
    identities.set(harness.id, harness);
    if (!descriptors.has(harness.id)) {
      // Snapshot metadata and the original callback before asynchronous acquisition.
      const mount = harness.mount.bind(harness);
      descriptors.set(
        harness.id,
        Object.freeze({
          id: harness.id,
          roles: Object.freeze([...harness.roles]),
          surfaces: Object.freeze([...harness.surfaces]),
          mount,
        })
      );
    }
    if (surface === "none") {
      if (harness.surfaces.length !== 0)
        throw new TypeError("An empty-payload integration must declare no surfaces.");
      continue;
    }
    const adapter = adapters[surface]({ harness: harness.id });
    const { role } = adapter;
    if (!harness.roles.includes(role) || !harness.surfaces.includes(surface))
      throw new TypeError("Native integration does not support its surface.");
    const matching = plan.surfaces.filter((item) => item.surface === surface && item.role === role);
    if (matching.length === 0) throw new TypeError("Native integration has no selected surface.");
    if (surface === "server/mcp" && matching.length !== 1)
      throw new TypeError("MCP requires exactly one selected server/mcp catalogue.");
    if (surface === "server/local" && matching.some((item) => covered.has(item.surfacePlanId)))
      throw new TypeError("A local handler cannot have multiple drivers.");
    for (const item of matching) {
      assignments.push({ surface: item, adapter });
      covered.add(item.surfacePlanId);
    }
  }
  if (menu) {
    // Count registered owners. A web harness can also serve internal RPC or several web plans.
    const owners = [...pairs.values()];
    if (owners.filter((surfaces) => surfaces.has("desktop/menubar")).length !== 1)
      throw new TypeError("Select exactly one desktop/menubar driver.");
    if (owners.filter((surfaces) => surfaces.has("web/app")).length !== 1)
      throw new TypeError("The desktop menu requires exactly one web/app owner.");
  }
  if (descriptors.size !== selected.size || covered.size !== plan.surfaces.length)
    throw new TypeError("Native integrations do not cover the selected process.");
  return Object.freeze({
    assignments: Object.freeze(assignments),
    harnesses: Object.freeze(plan.harnesses.map(({ harnessId }) => descriptors.get(harnessId)!)),
  });
}
