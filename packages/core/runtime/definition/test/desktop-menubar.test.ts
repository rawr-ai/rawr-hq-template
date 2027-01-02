import { expect, test } from "bun:test";
import { desktopMenubar } from "../src/desktop";

test("desktopMenubar is one cold, immutable Open contribution", () => {
  const { project, ...definition } = desktopMenubar;
  expect(definition).toEqual({
    kind: "plugin.definition",
    id: "desktop.menubar.open",
    role: "desktop",
    surface: "desktop/menubar",
    capability: "open",
    services: {},
    resourceRequirements: [],
  });
  const projection = project({ pluginId: definition.id });
  expect(projection).toEqual({
    kind: "plugin.projection",
    facts: { pluginId: definition.id, lane: "desktop/menubar", action: "open" },
  });
  for (const value of [
    desktopMenubar,
    definition.services,
    definition.resourceRequirements,
    projection,
    projection.facts,
  ])
    expect(Object.isFrozen(value)).toBe(true);
});
