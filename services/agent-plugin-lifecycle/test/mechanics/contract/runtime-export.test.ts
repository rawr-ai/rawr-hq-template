import type { ContentWorkspaceFailure } from "@habitat-ai/resource-content-workspace";
import { useService } from "@habitat-ai/sdk/service";
import { Clock, Effect, Logger } from "effect";
import { expect, it } from "vitest";

import * as lifecycle from "../../../src/client";
import { testRequest } from "../../support/modules/providers/fixture";
import {
  clockInvocation,
  createLifecycleTestClient,
  unavailableContentWorkspace,
} from "../../support/service/client";
import { runManagedLifecycle } from "../../support/service/managed";

it("offers cold selection without publishing construction or contract data", () => {
  const { serviceRuntimeExport } = lifecycle;
  expect(lifecycle).not.toHaveProperty("contract");
  expect(lifecycle).not.toHaveProperty("definition");
  expect(Reflect.ownKeys(serviceRuntimeExport).sort()).toEqual(["kind", "serviceId"]);
  expect(useService(serviceRuntimeExport).serviceId).toBe("habitat.agent-plugin-lifecycle");
  expect(() => useService({ ...serviceRuntimeExport })).toThrow();
});

const failure: ContentWorkspaceFailure = {
  _tag: "ContentWorkspaceFailure",
  operation: "inspect-git-workspace",
  reason: "GitFailed",
  detail: "No native provider mutation is needed for the context proof",
};

it("keeps simultaneous caller clocks distinct through native operations", async () => {
  const readings: { before: number; after?: number }[] = [];
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const contentWorkspace = {
    ...unavailableContentWorkspace(),
    inspectGitWorkspace: () =>
      Effect.gen(function* () {
        const reading: { before: number; after?: number } = {
          before: yield* Clock.currentTimeMillis,
        };
        readings.push(reading);
        if (readings.length === 2) entered.resolve();
        yield* Effect.promise(() => resume.promise);
        reading.after = yield* Clock.currentTimeMillis;
        return yield* Effect.fail(failure);
      }),
  };
  const client = createLifecycleTestClient({ contentWorkspace });
  expect(readings).toEqual([]);
  const completion = Promise.all([
    client.providers.test(
      testRequest,
      clockInvocation(() => new Date(1_000))
    ),
    client.providers.test(
      testRequest,
      clockInvocation(() => new Date(2_000))
    ),
  ]);
  let results: Awaited<typeof completion>;
  try {
    await Promise.race([
      entered.promise,
      completion.then(() => {
        throw new Error("The native calls settled before entering the gated resource");
      }),
    ]);
    expect(readings).toEqual([{ before: 1_000 }, { before: 2_000 }]);
  } finally {
    resume.resolve();
    results = await completion;
  }
  expect(results.map(({ classification }) => classification)).toEqual(["Blocked", "Blocked"]);
  expect(readings).toEqual([
    { before: 1_000, after: 1_000 },
    { before: 2_000, after: 2_000 },
  ]);
});

it("keeps the managed stderr preference per binding across overlapping calls", async () => {
  type Reading = { locator: string; before: boolean; after?: boolean };
  const readings: Reading[] = [];
  const bothEntered = Promise.withResolvers<void>();
  const workspace = {
    ...unavailableContentWorkspace(),
    inspectGitWorkspace: ({ locator }: { locator: string }) =>
      Effect.gen(function* () {
        const reading: Reading = { locator, before: yield* Logger.LogToStderr };
        readings.push(reading);
        if (readings.length === 2) bothEntered.resolve();
        yield* Effect.promise(() => bothEntered.promise).pipe(
          Effect.timeout("3 seconds"),
          Effect.orDie
        );
        reading.after = yield* Logger.LogToStderr;
        return yield* Effect.fail(failure);
      }),
  };

  await runManagedLifecycle(workspace, (client) =>
    Effect.gen(function* () {
      // Bind with opposite preferences, then execute both in the same ambient context.
      const bind = (locator: string, stderr: boolean) =>
        Effect.sync(() =>
          client.withInvocation({}).providers.test({
            ...testRequest,
            contentWorkspace: { ...testRequest.contentWorkspace, locator },
          })
        ).pipe(Effect.provideService(Logger.LogToStderr, stderr));
      const first = yield* bind("/tmp/first", true);
      const second = yield* bind("/tmp/second", false);
      expect(Effect.isEffect(first)).toBe(true);
      expect(Effect.isEffect(second)).toBe(true);
      expect(readings).toEqual([]);
      const results = yield* Effect.all([first, second], { concurrency: "unbounded" });
      expect(results.map(({ classification }) => classification)).toEqual(["Blocked", "Blocked"]);
    })
  );
  expect(readings).toHaveLength(2);
  expect(readings).toContainEqual({ locator: "/tmp/first", before: true, after: true });
  expect(readings).toContainEqual({ locator: "/tmp/second", before: false, after: false });
});
