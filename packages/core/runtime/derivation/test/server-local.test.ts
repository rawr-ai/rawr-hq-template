import { expect, test } from "bun:test";
import { Effect, Queue } from "effect";

import { readExecutionProjection } from "../../definition/src/execution";
import { defineServerLocalPlugin } from "../../definition/src/server-local-plugin";
import {
  assertExecutionDescriptorRefOwnData,
  executionDescriptorRefTuple,
} from "../src/execution-descriptor-ref";
import { executionDescriptorId } from "../src/identity-policy";
import { deriveServerFixture } from "./helpers/server-source-fixture";

test("local execution has one portable identity per selected owner and preserves the exact subscription", () => {
  let calls = 0;
  const subscribe = () => {
    calls++;
    return Queue.unbounded<void>();
  };
  const run = () => {
    calls++;
    return Effect.void;
  };
  const input = { capability: "reconcile", services: {}, run, subscribe };
  const primary = defineServerLocalPlugin(input);
  const sibling = defineServerLocalPlugin({ ...input, instance: "sibling" });
  const derived = deriveServerFixture([primary, sibling]);
  const selected = deriveServerFixture(
    [primary, sibling],
    ["server"],
    [],
    [{ pluginId: primary.id }]
  );
  const entries = derived.executionDescriptorTable.entries();
  expect(entries).toHaveLength(2);
  expect(new Set(entries.map(([ref]) => ref.ownerId)).size).toBe(2);
  expect(new Set(entries.map(([ref]) => ref.executionId)).size).toBe(2);
  expect(
    derived.graph.surfaceRuntimePlans.map((plan) => plan.executionDescriptorRefs.length)
  ).toEqual([1, 1]);
  expect(selected.executionDescriptorTable.entries()).toHaveLength(1);
  expect(selected.graph.plugins.map(({ plugin }) => plugin.instance)).toEqual([undefined]);
  for (const [ref, descriptor] of entries) {
    expect(ref).toEqual({
      kind: "execution.descriptor-ref",
      executionId: executionDescriptorId({ boundary: "plugin.server-local", ownerId: ref.ownerId }),
      ownerId: ref.ownerId,
      boundary: "plugin.server-local",
    });
    expect(executionDescriptorRefTuple(ref)).toEqual(["plugin.server-local", ref.ownerId]);
    expect(() => assertExecutionDescriptorRefOwnData({ ...ref, handlerId: "extra" })).toThrow(
      TypeError
    );
    expect(readExecutionProjection(descriptor)).toEqual({ kind: "server.local", subscribe });
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(descriptor.policy).toEqual({});
  }
  expect(derived.portableArtifact.executionDescriptorRefs).toEqual(entries.map(([ref]) => ref));
  expect(JSON.stringify(derived.portableArtifact)).not.toContain("subscribe");
  expect(calls).toBe(0);
});

test("server/local requires the exact cold declaration", () => {
  const plugin = defineServerLocalPlugin({
    capability: "reconcile",
    services: {},
    subscribe: () => Queue.unbounded<void>(),
    run: () => Effect.void,
  });
  expect(() => deriveServerFixture([{ ...plugin }])).toThrow("owning local plugin declaration");
});
