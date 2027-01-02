import { expect, expectTypeOf, test, vi } from "vitest";
import {
  type AppDefinition,
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type Entrypoint,
  type ProcessDefinition,
  type StartAppOptions,
} from "../src/app/index";
import { selectMacMenu } from "../src/app/menubar";
import { defineDesktopBackgroundPlugin, desktopMenubar } from "../src/plugins/desktop/index";
import { defineWebAppPlugin } from "../src/plugins/web/index";
import { deriveRuntimeArtifacts } from "../src/runtime/derivation/index";
import type { NativeIntegrationHarness, WebMountRecord } from "../src/runtime/harnesses/index";
import { defineRuntimeProfile } from "../src/runtime/profiles/index";

const load = vi.fn(async () => ({}));
function notes(instance?: string) {
  return defineWebAppPlugin.factory()({
    capability: "notes",
    instance,
    routes: [{ id: "home", path: "/", module: load }],
  })();
}
const web = notes();
const background = defineDesktopBackgroundPlugin.factory()({
  capability: "sync",
  services: {},
  backgrounds: [],
})();
const mount = vi.fn(async () => {
  throw new Error("Selection must not start a harness");
});
const menu = { id: "mac", roles: ["desktop"], surfaces: ["desktop/menubar"], mount } as const;
const http = { id: "http", roles: ["web"], surfaces: ["web/app"], mount } as const;
const options: StartAppOptions = {
  integrations: [{ surface: "web/app", harness: http }],
  signal: new AbortController().signal,
  sources: { appRoot: "." },
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
};

function entryFor(plugins: AppDefinition["plugins"], process: ProcessDefinition) {
  return defineEntrypoint({
    id: "local",
    app: defineApp({ id: "notes", plugins }),
    profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id] }),
    process: defineProcessCatalog({ main: process }).main,
    identity: {
      app: "notes",
      process: process.id,
      entrypoint: "local",
      deployment: "local",
      source: "notes",
    },
  });
}

const main = { id: "main", roles: ["web"] } as const;
const home = { pluginId: web.id };
const open = { pluginId: desktopMenubar.id };

test("adding the menu leaves headless startup and other desktop plugins alone", () => {
  const entry = entryFor([web, background], main);
  const launch = selectMacMenu(entry, options, menu);
  expectTypeOf(launch.entry).toMatchTypeOf<Entrypoint>();
  expectTypeOf(launch.options).toMatchTypeOf<StartAppOptions>();
  expectTypeOf<NativeIntegrationHarness<WebMountRecord>>().not.toMatchTypeOf<
    Parameters<typeof selectMacMenu>[2]
  >();
  expect(launch.entry.process.roles).toEqual(["web", "desktop"]);
  expect(launch.entry.identity).toEqual(entry.identity);
  expect(launch.entry.profile.harnesses).toEqual(["http", "mac"]);
  expect(launch.entry.app.plugins[0]).toBe(web);
  expect(launch.options.integrations).toEqual([
    ...options.integrations,
    { surface: "desktop/menubar", harness: menu },
  ]);
  expect(launch.options.signal).toBe(options.signal);
  expect(launch.options.finalization).toBe(options.finalization);
  const { topology } = deriveRuntimeArtifacts({ entrypoint: launch.entry, profileId: "local" });
  expect(topology.pluginIdentities).toStrictEqual([open, home]);
  expect(entry.process).not.toHaveProperty("pluginIdentities");
  expect(entry.profile.harnesses).toEqual(["http"]);
  expect(entry.app.plugins).toEqual([web, background]);
  expect(options.integrations).toHaveLength(1);
  expect(mount).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

test("explicit selections preserve named, unnamed and empty membership", () => {
  const preview = { ...home, instance: "preview" };
  for (const pluginIdentities of [[preview], [home], []]) {
    const entry = entryFor([web, notes("preview"), background], {
      ...main,
      roles: ["web", "desktop"],
      pluginIdentities,
    });
    const launch = selectMacMenu(entry, options, menu);
    expect(launch.entry.process.roles).toEqual(["web", "desktop"]);
    expect(launch.entry.process.pluginIdentities).toStrictEqual([...pluginIdentities, open]);
  }
});

test("adding the role and plugin cannot repair an invalid entry", () => {
  for (const [pluginIdentities, error] of [
    [[open], /unresolved process plugin identity/u],
    [[{ pluginId: background.id }], /unselected role/u],
    [[home, home], /duplicate process plugin identity/u],
  ] as const) {
    const entry = entryFor([web, background], { ...main, pluginIdentities });
    expect(() => selectMacMenu(entry, options, menu)).toThrow(error);
  }
  const ambiguous = entryFor([web, notes()], { ...main, pluginIdentities: [home] });
  expect(() => selectMacMenu(ambiguous, options, menu)).toThrow(/ambiguous/u);
});

test("adding desktop cannot authorize an unrelated empty-payload mount", () => {
  const initial = entryFor([web], main);
  const entry = defineEntrypoint({
    ...initial,
    profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id, "side"] }),
  });
  function select(roles: ProcessDefinition["roles"]) {
    const side = { id: "side", roles, surfaces: [], mount };
    return selectMacMenu(
      entry,
      {
        ...options,
        integrations: [...options.integrations, { surface: "none", harness: side }],
      },
      menu
    );
  }
  expect(() => select(["desktop"])).toThrow("original process");
  expect(select(["web", "desktop"]).entry.profile.harnesses).toEqual([http.id, "side", menu.id]);
  expect(mount).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

test("a second menu or a conflicting harness ID is refused during selection", () => {
  const entry = entryFor([web], main);
  const launch = selectMacMenu(entry, options, menu);
  expect(() => selectMacMenu(launch.entry, launch.options, menu)).toThrow(/only once/u);
  expect(() => selectMacMenu(entry, options, { ...menu, id: http.id })).toThrow(/harness ID/u);
});
