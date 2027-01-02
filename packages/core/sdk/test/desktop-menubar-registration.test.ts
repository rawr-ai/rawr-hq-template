import { os } from "@orpc/server";
import { Effect } from "effect";
import { expect, test } from "vitest";
import {
  type AppDefinition,
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type NativeIntegration,
  startApp,
} from "../src/app/index";
import { desktopMenubar } from "../src/plugins/desktop/index";
import { defineServerInternalPlugin } from "../src/plugins/server/index";
import { defineWebAppPlugin } from "../src/plugins/web/index";
import type {
  DesktopMenubarMountRecord,
  NativeIntegrationHarness,
  ServerMountRecord,
  WebMountRecord,
} from "../src/runtime/harnesses/index";
import { defineRuntimeProfile, providerSelection } from "../src/runtime/profiles/index";
import { providerFx } from "../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../src/runtime/resources/index";

const web = defineWebAppPlugin.factory()({
  capability: "notes",
  routes: [{ id: "home", path: "/", module: async () => ({}) }],
})();
const internal = defineServerInternalPlugin.factory()({
  capability: "notes",
  routeBase: "/rpc",
  services: {},
  internal: () => ({ read: os.handler(() => "ready") }),
})();

function fixture() {
  const events: string[] = [];
  const resource = defineRuntimeResource<"menu.proof", number>({
    id: "menu.proof",
    title: "Process lease",
    purpose: "Detect acquisition before menu validation",
  });
  const provider = defineRuntimeProvider({
    id: "menu.provider",
    title: "Lease provider",
    provides: resource,
    requires: [],
    build() {
      events.push("build");
      return providerFx.acquireRelease({
        acquire: Effect.sync(() => events.push("acquire")),
        release: () =>
          Effect.sync(() => {
            events.push("release");
          }),
      });
    },
  });
  const menu: NativeIntegrationHarness<DesktopMenubarMountRecord> = {
    id: "menu",
    roles: ["desktop"],
    surfaces: ["desktop/menubar"],
    async mount({ mountReadyPayloads }) {
      events.push("menu");
      expect(mountReadyPayloads).toHaveLength(1);
      const [record] = mountReadyPayloads;
      expect(record.payload).toEqual({ kind: "desktop/menubar", action: "open" });
      expect(Object.isFrozen(record.payload)).toBe(true);
      expect(record.payloadSchemas).toEqual([]);
      expect(record.serviceBindings).toEqual([]);
      expect(record.observations).toEqual([
        { kind: "surface.lowered", surfacePlanId: record.surfacePlanId, executionIds: [] },
      ]);
      return {
        stop: async () => {
          events.push("menu.stop");
        },
      };
    },
  };
  const host: NativeIntegrationHarness<WebMountRecord | ServerMountRecord> = {
    id: "web",
    roles: ["web", "server"],
    surfaces: ["web/app", "server/internal"],
    async mount({ mountReadyPayloads }) {
      events.push(
        mountReadyPayloads
          .map((record) => record.surface)
          .sort()
          .join("+")
      );
      return {
        stop: async () => {
          events.push("web.stop");
        },
      };
    },
  };
  function start(plugins: AppDefinition["plugins"], integrations: readonly NativeIntegration[]) {
    const app = defineApp({ id: "notes", plugins });
    const { main } = defineProcessCatalog({
      main: {
        id: "main",
        roles: ["web", "desktop", "server"],
        resourceRequirements: [requireResource({ resource, reason: "Process lease" })],
      },
    });
    const entry = defineEntrypoint({
      id: "installed",
      app,
      process: main,
      profile: defineRuntimeProfile({
        id: "local",
        providers: [providerSelection({ provider })],
        harnesses: [...new Set(integrations.map(({ harness }) => harness.id))],
      }),
      identity: {
        app: app.id,
        process: main.id,
        entrypoint: "installed",
        deployment: "local",
        source: "menubar-test",
      },
    });
    return startApp(entry, {
      integrations,
      sources: { appRoot: import.meta.dirname },
      finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
    });
  }
  return {
    events,
    resource,
    start,
    page: { surface: "web/app", harness: host } as const,
    rpc: { surface: "server/internal", harness: host } as const,
    bar: { surface: "desktop/menubar", harness: menu } as const,
  };
}

test.each([
  ["menu", ["menu", "server/internal+web/app", "web.stop", "menu.stop"]],
  ["z-menu", ["server/internal+web/app", "menu", "menu.stop", "web.stop"]],
] as const)(
  "the shared web and RPC owner works in either mount order with %s",
  async (id, order) => {
    const { events, start, page, rpc, bar } = fixture();
    const process = await start(
      [desktopMenubar, web, internal],
      [page, rpc, { ...bar, harness: { ...bar.harness, id } }]
    );
    await process.stop();
    expect(events).toEqual(["build", "acquire", ...order, "release"]);
  }
);

test("one web owner can serve multiple selected plans alongside the menu", async () => {
  const { events, start, page, bar } = fixture();
  const preview = defineWebAppPlugin.factory()({
    capability: "preview",
    routes: [{ id: "preview", path: "/preview", module: async () => ({}) }],
  })();
  const process = await start([desktopMenubar, web, preview], [page, bar]);
  await process.stop();
  expect(events).toContain("web/app+web/app");
  expect(events).toContain("menu");
});

test("menu selection refuses missing, duplicate and foreign owners before acquisition", async () => {
  const { events, resource, start, page, bar } = fixture();
  const both = [desktopMenubar, web];
  const other = { ...desktopMenubar, id: "desktop.menubar.other" };
  await expect(start([desktopMenubar], [bar])).rejects.toThrow("selected web/app");
  await expect(start(both, [bar])).rejects.toThrow("one web/app owner");
  await expect(start(both, [page])).rejects.toThrow("one desktop/menubar driver");
  await expect(start(both, [page, bar, bar])).rejects.toThrow("duplicated");
  await expect(
    start(both, [page, bar, { ...bar, harness: { ...bar.harness, id: "other" } }])
  ).rejects.toThrow("one desktop/menubar driver");
  await expect(
    start(both, [page, bar, { ...page, harness: { ...page.harness, id: "other" } }])
  ).rejects.toThrow("one web/app owner");
  await expect(start([...both, other], [page, bar])).rejects.toThrow(
    "one desktop/menubar contribution"
  );
  await expect(start([other, web], [page, bar])).rejects.toThrow("stock desktopMenubar");
  const bound = {
    ...desktopMenubar,
    resourceRequirements: [requireResource({ resource, reason: "Unexpected menu dependency" })],
  };
  await expect(start([bound, web], [page, bar])).rejects.toThrow("stock desktopMenubar");
  expect(events).toEqual([]);
});

test("ordinary web selection still permits independent web drivers", async () => {
  const { events, start, page } = fixture();
  const process = await start(
    [web],
    [page, { ...page, harness: { ...page.harness, id: "other" } }]
  );
  await process.stop();
  expect(events.filter((event) => event === "web/app")).toHaveLength(2);
  expect(events).not.toContain("menu");
});
