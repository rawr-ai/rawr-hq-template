import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type Entrypoint,
} from "../../../runtime/definition/src/app";
import { desktopMenubar } from "../../../runtime/definition/src/desktop";
import { defineRuntimeProfile } from "../../../runtime/definition/src/profile";
import { deriveNormalizedRuntimeTopology } from "../../../runtime/derivation/src/normalized-runtime-topology";
import type { DesktopMenubarMountRecord, NativeIntegrationHarness } from "./integrations";
import type { StartAppOptions } from "./start-app";

/** Add the stock menu only to the installed launch. Mounting and publication happen later. */
export function selectMacMenu(
  entry: Entrypoint,
  options: StartAppOptions,
  menuHarness: NativeIntegrationHarness<DesktopMenubarMountRecord>
) {
  // Resolve before adding desktop. Otherwise a new role could select siblings or
  // make an originally invalid selection appear valid.
  const topology = deriveNormalizedRuntimeTopology({
    entrypoint: entry,
    profileId: entry.profile.id,
  });
  if (entry.app.plugins.some((plugin) => plugin.id === desktopMenubar.id))
    throw new TypeError("Select the stock Mac menu only once.");
  const harnesses = entry.profile.harnesses ?? [];
  if (harnesses.includes(menuHarness.id) || entry.process.harness === menuHarness.id)
    throw new TypeError("The Mac menu needs its own harness ID.");

  const { roles } = entry.process;
  // Adding desktop must never authorize a previously unrelated native driver.
  for (const { harness } of options.integrations) {
    if (!harness.roles.some((role) => roles.includes(role)))
      throw new TypeError("The original process does not select this harness role.");
  }
  const { installed } = defineProcessCatalog({
    installed: {
      ...entry.process,
      roles: roles.includes("desktop") ? roles : [...roles, "desktop"],
      pluginIdentities: [...topology.pluginIdentities, { pluginId: desktopMenubar.id }],
    },
  });
  return {
    topology,
    entry: defineEntrypoint({
      ...entry,
      app: defineApp({ id: entry.app.id, plugins: [...entry.app.plugins, desktopMenubar] }),
      process: installed,
      profile: defineRuntimeProfile({
        ...entry.profile,
        harnesses: [...harnesses, menuHarness.id],
      }),
    }),
    options: {
      ...options,
      integrations: [...options.integrations, { surface: "desktop/menubar", harness: menuHarness }],
    } satisfies StartAppOptions,
  };
}
