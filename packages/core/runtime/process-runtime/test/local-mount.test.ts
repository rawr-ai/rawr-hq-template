import { expect, test } from "bun:test";
import { Effect, Queue } from "effect";

import { compileRuntimePlan } from "../../compiler/src/compile-runtime-plan";
import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  defineRuntimeProfile,
} from "../../definition/src/index";
import { defineServerLocalPlugin } from "../../definition/src/server-local-plugin";
import { deriveRuntimeArtifacts } from "../../derivation/src/index";
import { provisionProcess } from "../../substrate/effect/src/provision-process";
import { createLocalAdapter } from "../src/adapters/local";
import { createProcessRuntime } from "../src/create-process-runtime";

function deriveLocal() {
  const app = defineApp({
    id: "fixture",
    plugins: [
      defineServerLocalPlugin({
        capability: "reconcile",
        services: {},
        subscribe: () => Queue.sliding<void>(1),
        run: () => Effect.void,
      }),
    ],
  });
  const { process } = defineProcessCatalog({
    process: { id: "process", roles: ["server"], harness: "local" },
  });
  const profile = defineRuntimeProfile({ id: "fixture", providers: [] });
  const entrypoint = defineEntrypoint({
    id: "local",
    app,
    process,
    profile,
    identity: {
      app: app.id,
      process: process.id,
      entrypoint: "local",
      deployment: "test",
      source: "fixture",
    },
  });
  return deriveRuntimeArtifacts({ entrypoint, profileId: profile.id });
}

async function fixture() {
  const derivation = deriveLocal();
  const compilation = compileRuntimePlan({ derivation });
  const provisioned = await provisionProcess({
    compilation,
    bootgraph: {
      kind: "bootgraph.ordered",
      modules: [],
      order: [],
      rollbackOrder: [],
      releaseOrder: [],
    },
    sources: { appRoot: import.meta.dir },
  });
  return { compilation, provisioned, descriptorTable: derivation.executionDescriptorTable };
}

test("assembly rejects another executable table even with identical local identities", async () => {
  const original = await fixture();
  const other = deriveLocal().executionDescriptorTable;
  expect(original.descriptorTable.entries()[0]![0]).toEqual(other.entries()[0]![0]);
  try {
    await expect(createProcessRuntime({ ...original, descriptorTable: other })).rejects.toThrow(
      "execution descriptor table"
    );
  } finally {
    await original.provisioned.managedRuntime.dispose();
  }
});

test("closure before activation retires a dormant payload without handing out a drain", async () => {
  const input = await fixture();
  const runtime = await createProcessRuntime(input);
  const { plan } = input.compilation;
  try {
    const adapter = createLocalAdapter({ harness: plan.harnesses[0]!.harnessId });
    const ready = runtime.prepareMounts({
      launchIdentity: plan.identity,
      assignments: [{ surface: plan.surfaces[0]!, adapter }],
    });
    let entered = false;
    const lifetime = ready.records[0]!.payload.serve(() => {
      entered = true;
      return Effect.void;
    }, new AbortController().signal);
    expect(ready.closeAdmission()).toBeUndefined();
    await lifetime;
    expect(entered).toBe(false);
    await expect(
      ready.records[0]!.payload.serve(() => Effect.void, new AbortController().signal)
    ).rejects.toThrow("already has an owner");
  } finally {
    await runtime.stop();
  }
});
