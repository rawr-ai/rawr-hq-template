import { expect, test } from "bun:test";
import { os } from "@orpc/server";
import { Effect, Layer } from "effect";

import {
  defineRuntimeResource,
  defineServerApiPlugin,
  defineServerInternalPlugin,
  defineService,
  requireResource,
  useService,
} from "../../definition/src/index";
import { defineServerMcpPlugin } from "../../definition/src/server-mcp-plugin";
import { readRuntimeDerivationHandoff } from "../src/index";
import { deriveServerFixture } from "./helpers/server-source-fixture";
import { coldService } from "./support/cold-service";

test("selected native server factories and route bases remain exact, cold and nonportable", () => {
  let factories = 0;
  let bodies = 0;
  const api = () => {
    factories++;
    return {
      hello: os.handler(() => {
        bodies++;
        return "public";
      }),
    };
  };
  const internal = () => {
    factories++;
    return {
      hello: os.handler(() => {
        bodies++;
        return "internal";
      }),
    };
  };
  const plugins = [
    defineServerApiPlugin.factory()({
      capability: "native",
      services: {},
      routeBase: "/api",
      api,
    })(),
    defineServerInternalPlugin.factory()({
      capability: "native",
      services: {},
      routeBase: "/rpc",
      internal,
    })(),
  ];
  const result = deriveServerFixture(plugins);
  const handoff = readRuntimeDerivationHandoff(result);
  expect(handoff.serverSources).toHaveLength(2);
  expect(handoff.serverSources.map(([id]) => id)).toEqual(
    result.graph.surfaceRuntimePlans.map(({ surfacePlanId }) => surfacePlanId)
  );
  for (const [id, source] of handoff.serverSources) {
    if (source.kind === "server/mcp") throw new Error("Expected a server router source.");
    const plan = result.graph.surfaceRuntimePlans.find((surface) => surface.surfacePlanId === id)!;
    expect(plan.surface).toBe(source.kind);
    expect(source.createRouter).toBe(source.kind === "server/api" ? api : internal);
    expect(source.routeBase).toBe(source.kind === "server/api" ? "/api" : "/rpc");
    expect(Object.isFrozen(source)).toBe(true);
    expect(Object.isFrozen(source.createRouter)).toBe(false);
  }
  expect(Object.isFrozen(handoff.serverSources)).toBe(true);
  expect(handoff.serverSources.every(Object.isFrozen)).toBe(true);
  expect(result.executionDescriptorTable.entries()).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("routeBase");
  expect(JSON.stringify(result.portableArtifact)).not.toContain("createRouter");
  expect({ factories, bodies }).toEqual({ factories: 0, bodies: 0 });

  const sibling = deriveServerFixture(plugins, ["cli"]);
  expect(readRuntimeDerivationHandoff(sibling).serverSources).toEqual([]);
  expect({ factories, bodies }).toEqual({ factories: 0, bodies: 0 });
});

test("socket acquisition stays cold and private through server selection", () => {
  let opens = 0;
  const open = () => {
    opens++;
    return Effect.succeed("connected");
  };
  const plugin = defineServerApiPlugin.factory()({
    capability: "socket",
    services: {},
    routeBase: "/api",
    api: () => ({}),
    webSocket: {
      path: "/live",
      admit: () => ({ caller: {} }),
      open,
      router: (rpc) => ({ read: rpc.handler(({ context }) => context.connection) }),
    },
  })();
  const result = deriveServerFixture([plugin]);
  const source = readRuntimeDerivationHandoff(result).serverSources[0]?.[1];
  if (source?.kind !== "server/api") throw new Error("Expected a public API source.");
  expect(source.webSocket?.open).toBe(open);
  expect(JSON.stringify(result.portableArtifact)).not.toContain("/live");
  expect(result.executionDescriptorTable.entries()).toEqual([]);
  expect(opens).toBe(0);
});

test("MCP retains its exact selected registration and ordinary capability references", () => {
  const service = coldService(defineService({ id: "mcp-source-service", deps: {} }));
  const resource = defineRuntimeResource({
    id: "mcp-source-resource",
    title: "MCP resource",
    purpose: "Source selection proof",
  });
  const requirement = requireResource({
    resource,
    instance: "primary",
    optional: true,
    reason: "Read optional fixture data",
  });
  let registrations = 0;
  const register = () => {
    registrations++;
    return Layer.empty;
  };
  const plugin = defineServerMcpPlugin({
    capability: "native",
    services: { selected: useService(service) },
    resourceRequirements: [requirement],
    register,
  });
  const result = deriveServerFixture([plugin]);
  const handoff = readRuntimeDerivationHandoff(result);
  const surface = result.graph.surfaceRuntimePlans[0]!;
  const [id, source] = handoff.serverSources[0]!;
  if (source.kind !== "server/mcp") throw new Error("Expected an MCP registration source.");
  expect(id).toBe(surface.surfacePlanId);
  expect(source.register).toBe(register);
  expect(Object.keys(source)).toEqual(["kind", "register"]);
  expect(Object.isFrozen(source)).toBe(true);
  expect(surface.serviceBindings.map(({ localName }) => localName)).toEqual(["selected"]);
  expect(surface.resourceRequirementIds).toHaveLength(1);
  expect(new Map(handoff.resourceReferences).get(surface.resourceRequirementIds[0]!)).toBe(
    requirement
  );
  expect(result.executionDescriptorTable.entries()).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("register");
  const sibling = deriveServerFixture([plugin], ["cli"]);
  expect(readRuntimeDerivationHandoff(sibling).serverSources).toEqual([]);
  expect(registrations).toBe(0);
});

test("derivation refuses selected MCP definitions with a missing or malformed callback", () => {
  const plugin = defineServerMcpPlugin({
    capability: "native",
    services: {},
    register: () => Layer.empty,
  });
  const { register, ...missing } = plugin;
  expect(() => deriveServerFixture([missing])).toThrow(TypeError);
  const malformed = { ...missing, register: {} };
  expect(() => deriveServerFixture([malformed])).toThrow(TypeError);
  const wrongRole = { ...missing, role: "cli" as const, register };
  expect(() => deriveServerFixture([wrongRole], ["cli"])).toThrow(TypeError);
});

test("derivation follows the exact MCP callback through copies and refuses unbuilt replacements", () => {
  const register = () => Layer.empty;
  const plugin = defineServerMcpPlugin({
    capability: "native",
    services: {},
    register,
  });
  for (const copy of [{ ...plugin }, Object.assign({}, plugin)]) {
    const result = deriveServerFixture([copy]);
    expect(readRuntimeDerivationHandoff(result).serverSources[0]?.[1]).toEqual({
      kind: "server/mcp",
      register,
    });
  }

  const replaced = { ...plugin, register: () => Layer.empty };
  expect(() => deriveServerFixture([replaced])).toThrow("defineServerMcpPlugin()");
});
