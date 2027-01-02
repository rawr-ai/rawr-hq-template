import { expect, test } from "bun:test";
import { compileRuntimePlan } from "../../compiler/src/compile-runtime-plan";
import { defineApp, defineEntrypoint, defineProcessCatalog } from "../../definition/src/app";
import { desktopMenubar } from "../../definition/src/desktop";
import { defineWebAppPlugin } from "../../definition/src/plugin";
import { defineRuntimeProfile } from "../../definition/src/profile";
import { deriveRuntimeArtifacts } from "../../derivation/src/derive-runtime-artifacts";
import { assertDesktopMenubarPlan } from "../src/adapters/desktop-menubar";

test("only the exact unbound Open plan qualifies for menubar lowering", () => {
  const web = defineWebAppPlugin.factory()({
    capability: "notes",
    routes: [{ id: "home", path: "/", module: async () => ({}) }],
  })();
  const app = defineApp({ id: "notes", plugins: [web, desktopMenubar] });
  const profile = defineRuntimeProfile({ id: "local", providers: [] });
  const { main } = defineProcessCatalog({ main: { id: "main", roles: ["desktop", "web"] } });
  const entrypoint = defineEntrypoint({
    id: "installed",
    app,
    profile,
    process: main,
    identity: {
      app: app.id,
      process: main.id,
      entrypoint: "installed",
      deployment: "local",
      source: "menubar-test",
    },
  });
  const derivation = deriveRuntimeArtifacts({ entrypoint, profileId: profile.id });
  const { plan } = compileRuntimePlan({ derivation });
  const menu = plan.surfaces.find((item) => item.surface === "desktop/menubar");
  const page = plan.surfaces.find((item) => item.surface === "web/app");
  if (!menu || !page) throw new Error("Expected both selected surfaces.");
  expect(plan.executionPlans).toEqual([]);
  expect(menu.executionDescriptorRefs).toEqual([]);
  expect(page.webRouteModuleRefs).toHaveLength(1);
  assertDesktopMenubarPlan(menu);
  for (const invalid of [
    page,
    { ...menu, pluginOwnerId: page.pluginOwnerId },
    { ...menu, capability: "edit" },
    { ...menu, instance: "second" },
    { ...menu, webRouteModuleRefs: page.webRouteModuleRefs },
  ])
    expect(() => assertDesktopMenubarPlan(invalid)).toThrow("stock desktopMenubar");
});
