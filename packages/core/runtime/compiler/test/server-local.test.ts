import { expect, test } from "bun:test";
import { Effect, Queue } from "effect";

import { attachExecutionProjection } from "../../definition/src/execution";
import { defineServerLocalPlugin } from "../../definition/src/server-local-plugin";
import { createExecutionDescriptorTable } from "../../derivation/src/derive-execution-descriptor-table";
import { deriveServerFixture } from "../../derivation/test/helpers/server-source-fixture";
import { compileRuntimePlan } from "../src/compile-runtime-plan";
import { alterHandoff } from "./helpers/handoff-fixture";

function localFixture() {
  let calls = 0;
  const plugin = defineServerLocalPlugin({
    capability: "reconcile",
    services: {},
    subscribe() {
      calls++;
      return Queue.unbounded<void>();
    },
    run() {
      calls++;
      return Effect.void;
    },
  });
  return { derivation: deriveServerFixture([plugin]), calls: () => calls };
}

test("compiles one local execution without acquiring its subscription or invoking the handler", () => {
  const { derivation, calls } = localFixture();
  const { plan } = compileRuntimePlan({ derivation });
  const [ref] = derivation.executionDescriptorTable.entries()[0]!;
  expect(plan.surfaces.map((surface) => surface.surface)).toEqual(["server/local"]);
  expect(plan.executionPlans.map((execution) => execution.ref)).toEqual([ref]);
  expect(JSON.stringify(plan)).not.toContain("subscribe");
  expect(calls()).toBe(0);
});

test("refuses a local surface with no handler reference", () => {
  const { derivation, calls } = localFixture();
  const changed = alterHandoff(derivation, (handoff) => ({
    ...handoff,
    graph: {
      ...handoff.graph,
      surfaceRuntimePlans: handoff.graph.surfaceRuntimePlans.map((surface) => ({
        ...surface,
        executionDescriptorRefs: [],
      })),
    },
  }));
  expect(() => compileRuntimePlan({ derivation: changed })).toThrow(
    "local surface handler cardinality"
  );
  expect(calls()).toBe(0);
});

test("refuses another surface's private projection on a local handler reference", () => {
  const { derivation, calls } = localFixture();
  const [ref, descriptor] = derivation.executionDescriptorTable.entries()[0]!;
  const wrongProjection = attachExecutionProjection(
    { ...descriptor },
    { kind: "web.route", path: "/example" }
  );
  const changed = alterHandoff(derivation, (handoff) => ({
    ...handoff,
    executionDescriptorTable: createExecutionDescriptorTable([[ref, wrongProjection]]),
  }));
  expect(() => compileRuntimePlan({ derivation: changed })).toThrow(
    "selected local execution projection"
  );
  expect(calls()).toBe(0);
});

test("rejects a replacement local subscription with the original handler, ID and policy", () => {
  const { derivation, calls } = localFixture();
  const [ref, descriptor] = derivation.executionDescriptorTable.entries()[0]!;
  const other = attachExecutionProjection(
    { ...descriptor },
    { kind: "server.local", subscribe: () => Queue.unbounded<void>() }
  );
  const changed = alterHandoff(derivation, (handoff) => handoff);
  Reflect.set(changed, "executionDescriptorTable", createExecutionDescriptorTable([[ref, other]]));
  expect(() => compileRuntimePlan({ derivation: changed })).toThrow("execution descriptor table");
  expect(calls()).toBe(0);
});
