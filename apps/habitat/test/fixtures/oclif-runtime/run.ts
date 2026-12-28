import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { type NativeIntegration, startApp } from "@habitat-ai/sdk/app";
import { createOclifHost } from "../../../dist/host.js";
import {
  appRoot,
  dataPath,
  entrypoint,
  primaryFailure,
  record,
  sourceBundle,
  startupFailure,
  waitForStartupGate,
} from "./app.js";

const makeHost = (args: string[]) =>
  createOclifHost({
    harnessId: "native.oclif",
    root: appRoot,
    sourceBundle,
    args,
  });
const host = makeHost(process.argv.slice(2));
const integration = startupFailure
  ? {
      ...host.integration,
      harness: {
        ...host.integration.harness,
        async mount(input: Parameters<typeof host.integration.harness.mount>[0]) {
          const handle = await host.integration.harness.mount(input);
          record("native.mounted");
          return {
            ...handle,
            async stop() {
              record("native.stop");
              await handle.stop();
              record("native.stopped");
            },
          };
        },
      },
    }
  : host.integration;
const laterFailure: NativeIntegration = {
  surface: "cli/commands",
  harness: {
    id: "native.zz-after",
    roles: ["cli"],
    surfaces: ["cli/commands"],
    async mount() {
      await waitForStartupGate();
      record("startup.fail");
      throw new Error("STARTUP_MOUNT_FAILURE");
    },
  },
};
const startup = (selected: NativeIntegration = integration) => {
  record("startup");
  return startApp(entrypoint, {
    sources: { appRoot },
    integrations: [selected, ...(startupFailure ? [laterFailure] : [])],
    finalization: { policy: "waitForNativeStop", deadlineMs: 0 },
    observation: {
      sink: {
        publish(event) {
          if (event.name?.startsWith("oclif.")) record(event.name);
        },
      },
    },
  }).then((started) => {
    writeFileSync(
      dataPath("ready-catalog.json"),
      JSON.stringify({
        selectedExecutionIds: sourceBundle.entries.map(({ ref }) => ref.executionId),
        catalog: started.catalog(),
      })
    );
    return started;
  });
};
if (process.env.HABITAT_FIXTURE_ACQUIRE_GATE === "1") {
  process.on("SIGINT", () => record("signal.received"));
  process.on("SIGTERM", () => record("signal.received"));
}

const stdinCache = '{"message":"CACHED_NATIVE_STDIN"}';
const existingOclif: unknown = Reflect.get(globalThis, "oclif");
const nativeGlobals = Object.assign(globalThis, {
  oclif: {
    ...(typeof existingOclif === "object" && existingOclif !== null ? existingOclif : {}),
    stdinCache,
  },
});
// Native handle() can terminate synchronously; POSIX signal termination skips this receipt.
process.once("exit", () => {
  writeFileSync(
    dataPath("stdin-state.json"),
    JSON.stringify({
      cacheUnchanged: nativeGlobals.oclif.stdinCache === stdinCache,
    })
  );
});
if (process.env.HABITAT_FIXTURE_REPEAT === "1") {
  process.exitCode = 23;
  const sentinel = () => {};
  process.stdout.on("drain", sentinel);
  const baseline = process.stdout.listeners("drain");
  for (const mode of ["success", "failure", "success", "failure"]) {
    const current = makeHost(["probe", mode, "--count=3"]);
    const result = current.run(() => startup(current.integration));
    if (mode === "failure") await assert.rejects(result, (error) => error === primaryFailure);
    else {
      const value = await result;
      assert.ok(value && typeof value === "object" && "mode" in value);
      assert.equal(value.mode, mode);
    }
    assert.equal(process.exitCode, 23);
    assert.deepEqual(process.stdout.listeners("drain"), baseline);
  }
  process.stdout.off("drain", sentinel);
} else if (process.env.HABITAT_FIXTURE_CAPTURE === "1") {
  process.exitCode = 23;
  await host.run(startup).then(
    (result) => record(`captured:${JSON.stringify(result)}`),
    (error) => {
      if (error !== primaryFailure) throw error;
      record(`rejected:${primaryFailure.message}`);
    }
  );
} else {
  await host.execute(startup);
}
