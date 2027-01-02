import type { DesktopMenubarPayload } from "../../process-runtime/src/adapters/desktop-menubar";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type { HarnessDescriptor, HarnessHealthKind, HarnessHealthReport } from "../src/index";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";
import type { MenuBinding } from "./connection";

type MenuRecord = MountReadySurfaceRuntimeRecord<DesktopMenubarPayload>;

/** The native acknowledgement stages Open. The installed entry decides when a URL is available. */
export function createMenuDriver(binding: MenuBinding): HarnessDescriptor<MenuRecord> {
  const id = "desktop.menubar.open";
  return {
    id,
    roles: ["desktop"],
    surfaces: ["desktop/menubar"],
    async mount({ launchIdentity, requiredResources, roles, mountReadyPayloads }) {
      assertRequiredResourcesReady(requiredResources);
      const [record] = mountReadyPayloads;
      if (
        !roles.includes("desktop") ||
        mountReadyPayloads.length !== 1 ||
        record.role !== "desktop" ||
        record.surface !== "desktop/menubar" ||
        record.payload.kind !== "desktop/menubar" ||
        record.payload.action !== "open"
      )
        throw new TypeError("The Mac launcher requires one selected Open menu.");
      let stopped = false;
      const stop = createOwnerStop(async () => {
        stopped = true;
        await binding.detach();
      });
      try {
        binding.signal.throwIfAborted();
        await binding.attach();
        binding.signal.throwIfAborted();
      } catch {
        await stop();
        throw new Error("The Mac launcher could not attach the menu.");
      }
      const report = async (kind: HarnessHealthKind): Promise<HarnessHealthReport> => {
        const active = !stopped && !binding.signal.aborted;
        return {
          launchIdentity,
          harnessId: id,
          kind,
          status: active ? "passing" : "failing",
          findings: active
            ? []
            : [
                {
                  code: "desktop.menubar.detached",
                  message: "The Mac menu is no longer connected.",
                  severity: "error",
                },
              ],
        };
      };
      return { stop, readiness: () => report("readiness"), liveness: () => report("liveness") };
    },
  };
}
