import { expect, test } from "bun:test";
import { Layer } from "effect";

import { defineRuntimeResource, requireResource } from "../src/resource";
import { defineServerMcpPlugin } from "../src/server-mcp-plugin";

test("server MCP factory snapshots its declaration and leaves native registration cold", () => {
  const resource = defineRuntimeResource({ id: "label", title: "Label", purpose: "Cold proof" });
  const requirement = requireResource({ resource, instance: "primary", reason: "Read label" });
  const resourceRequirements = [requirement];
  let registrations = 0;
  const register = () => {
    registrations++;
    return Layer.empty;
  };
  const factory = defineServerMcpPlugin.factory<{ instance: string }>()(({ instance }) => ({
    capability: "labels",
    instance,
    services: {},
    resourceRequirements,
    register,
  }));
  const plugin = factory({ instance: "primary" });
  resourceRequirements.length = 0;
  expect([plugin.id, plugin.role, plugin.surface, plugin.instance]).toEqual([
    "server.mcp.labels",
    "server",
    "server/mcp",
    "primary",
  ]);
  expect(plugin.register).toBe(register);
  expect(plugin.resourceRequirements[0]).toBe(requirement);
  expect(Object.isFrozen(plugin.resourceRequirements)).toBe(true);
  expect(Object.isFrozen(plugin.services)).toBe(true);
  expect(Object.isFrozen(register)).toBe(false);
  expect(registrations).toBe(0);
});

test("server MCP factory refuses authored host controls and noncallable registration", () => {
  const input = { capability: "native", services: {}, register: () => Layer.empty };
  for (const key of ["id", "role", "surface", "host", "url", "path", "identity", "router"]) {
    const invalid = { ...input, [key]: "unexpected" };
    expect(() => defineServerMcpPlugin.factory()(invalid)()).toThrow(TypeError);
  }
  const invalid = { ...input };
  Reflect.set(invalid, "register", null);
  expect(() => defineServerMcpPlugin.factory()(invalid)()).toThrow(TypeError);
});
