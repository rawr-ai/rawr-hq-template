import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Effect } from "effect";
import { expect, test } from "vitest";
import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  isStartAppAbort,
  type StartAppOptions,
  startApp,
} from "../src/app/index";
import { prepareApp } from "../src/app/start-app";
import { defineRuntimeProfile, providerSelection } from "../src/runtime/profiles/index";
import { type ProviderFx, providerFx } from "../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../src/runtime/resources/index";

const ownerReason = new Error("private owner reason");

function fixture(
  input: {
    acquire?: ProviderFx<void, unknown>;
    releaseDependency?: ProviderFx<void>;
    interruptible?: true;
    timed?: boolean;
  } = {}
) {
  const events: string[] = [];
  const providerBuilds: number[] = [];
  const resources = [1, 2, 3, 4].map((id) =>
    defineRuntimeResource<string, number>({
      id: `cancel.lease${id}`,
      title: `Lease ${id}`,
      purpose: "Verify startup release order",
    })
  );
  const needs = resources.map((resource) => requireResource({ resource, reason: "Order leases" }));
  const providers = resources.map((resource, index) => {
    const lease = index + 1;
    const provider = defineRuntimeProvider({
      id: `${resource.id}.provider`,
      title: `Provider ${lease}`,
      provides: resource,
      requires: index === 0 ? [] : [needs[index - 1]],
      build() {
        providerBuilds.push(lease);
        return providerFx.acquireRelease({
          acquire: Effect.gen(function* () {
            if (lease === 3 && input.acquire) yield* input.acquire;
            events.push(`acquire ${lease}`);
            return lease;
          }),
          release: (value) =>
            Effect.gen(function* () {
              if (value === 2 && input.releaseDependency) yield* input.releaseDependency;
              events.push(`release ${value}`);
            }),
          policy: {
            acquire:
              lease === 3
                ? {
                    interruptible: input.interruptible,
                    timeout: input.timed ? { duration: "1 minutes" } : undefined,
                  }
                : undefined,
            release: lease === 2 ? { interruptible: true } : undefined,
          },
        });
      },
    });
    return providerSelection({ resource, provider });
  });
  const app = defineApp({ id: "cancel.app", plugins: [] });
  const profile = defineRuntimeProfile({ id: "local", providers });
  const processDef = defineProcessCatalog({
    main: { id: "main", roles: ["agent"], resourceRequirements: [needs[3]] },
  }).main;
  const entrypoint = defineEntrypoint({
    id: "cancel",
    app,
    profile,
    process: processDef,
    identity: {
      app: app.id,
      process: processDef.id,
      entrypoint: "cancel",
      deployment: "local",
      source: "sdk-start-cancellation-test",
    },
  });
  const options: StartAppOptions = {
    sources: { appRoot: process.cwd() },
    integrations: [],
    finalization: { policy: "waitForNativeStop", deadlineMs: 100 },
  };
  return { entrypoint, options, events, providerBuilds };
}

function startExpectingFailure(f: ReturnType<typeof fixture>, signal: AbortSignal) {
  let settled = false;
  const failure = startApp(f.entrypoint, { ...f.options, signal })
    .then(
      async (process) => {
        await process.stop();
        return new Error("Expected startup to reject");
      },
      (error: unknown) => error
    )
    .finally(() => {
      settled = true;
    });
  return {
    failure,
    async waitFor<T>(barrier: Promise<T>) {
      return Promise.race([
        barrier,
        failure.then((error) => {
          throw error;
        }),
      ]);
    },
    async expectPending() {
      await setImmediate();
      expect(settled).toBe(false);
    },
  };
}

function expectAbort(error: unknown, additionalFailure: boolean) {
  assert(isStartAppAbort(error), "Expected a Habitat startup abort");
  expect(error.name).toBe("AbortError");
  expect(error.code).toBe("HABITAT_START_ABORTED");
  expect(error.additionalFailure).toBe(additionalFailure);
  expect(error).not.toHaveProperty("cause");
  expect(error).not.toHaveProperty("reason");
  expect(`${String(error)}${JSON.stringify(error)}`).not.toContain("private");
}

test("a launcher can compare the compiled selection or cancel it without building a provider", async () => {
  const owner = new AbortController();
  const f = fixture();
  const prepared = prepareApp(f.entrypoint, { ...f.options, signal: owner.signal });
  expect(prepared.plan.providerSelections).toHaveLength(4);
  expect(f.providerBuilds).toEqual([]);
  owner.abort(ownerReason);
  const result = await prepared.start().catch((error: unknown) => error);
  expectAbort(result, false);
  expect(f.providerBuilds).toEqual([]);
  expect(f.events).toEqual([]);
});

test.each([
  { cleanupDefect: false, timed: false },
  { cleanupDefect: true, timed: false },
  { cleanupDefect: true, timed: true },
])(
  "interrupts a held read and joins cleanup (defect $cleanupDefect, timeout $timed)",
  async ({ cleanupDefect, timed }) => {
    const owner = new AbortController();
    owner.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
    const reading = Promise.withResolvers<AbortSignal>();
    const read = Promise.withResolvers<void>();
    const readAborted = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    const acquire = providerFx
      .tryPromise({
        try: (signal) => {
          const interrupted = new Promise<never>((_, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                readAborted.resolve();
                reject(signal.reason);
              },
              { once: true }
            );
          });
          reading.resolve(signal);
          return Promise.race([read.promise, interrupted]);
        },
        catch: () => ({ _tag: "ReadFailed", detail: "private read failure" }) as const,
      })
      .pipe(
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            cleanup.resolve();
            yield* Effect.promise(() => finishCleanup.promise);
            f.events.push("partial cleanup");
            if (cleanupDefect) return yield* Effect.die(new Error("private cleanup failure"));
          })
        )
      );
    const f = fixture({ acquire, interruptible: true, timed });
    const start = startExpectingFailure(f, owner.signal);
    try {
      const effectSignal = await start.waitFor(reading.promise);
      expect(effectSignal).not.toBe(owner.signal);
      expect(effectSignal.aborted).toBe(false);
      owner.abort(ownerReason);
      await start.waitFor(Promise.all([readAborted.promise, cleanup.promise]));
      await start.expectPending();
      expect(effectSignal.aborted).toBe(true);
      expect(f.events).toEqual(["acquire 1", "acquire 2"]);

      finishCleanup.resolve();
      expectAbort(await start.failure, cleanupDefect);
      expect(f.events).toEqual([
        "acquire 1",
        "acquire 2",
        "partial cleanup",
        "release 2",
        "release 1",
      ]);
      expect(f.providerBuilds).toEqual([1, 2, 3]);
    } finally {
      read.resolve();
      finishCleanup.resolve();
    }
  }
);

test("reentrant abort lets a masked acquisition finish and releases it before its dependencies", async () => {
  const owner = new AbortController();
  const aborted = Promise.withResolvers<void>();
  const acquired = Promise.withResolvers<void>();
  const f = fixture({
    acquire: Effect.promise(() => {
      owner.abort(ownerReason);
      aborted.resolve();
      return acquired.promise;
    }),
  });
  const start = startExpectingFailure(f, owner.signal);
  try {
    await start.waitFor(aborted.promise);
    await start.expectPending();
    expect(f.events).toEqual(["acquire 1", "acquire 2"]);

    acquired.resolve();
    expectAbort(await start.failure, false);
    expect(f.events).toEqual([
      "acquire 1",
      "acquire 2",
      "acquire 3",
      "release 3",
      "release 2",
      "release 1",
    ]);
    expect(f.providerBuilds).toEqual([1, 2, 3]);
  } finally {
    acquired.resolve();
  }
});

test.each(["before", "after"] as const)(
  "startup preserves whether provider failure occurred %s abort",
  async (order) => {
    const owner = new AbortController();
    const failure = Object.freeze({
      name: "AbortError",
      code: "HABITAT_START_ABORTED",
      additionalFailure: false,
      message: "private provider failure",
    });
    const blocked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const hold = Effect.promise(() => {
      blocked.resolve();
      return resume.promise;
    });
    const f = fixture(
      order === "before"
        ? { acquire: Effect.fail(failure), releaseDependency: hold }
        : { acquire: Effect.andThen(hold, Effect.fail(failure)) }
    );
    const start = startExpectingFailure(f, owner.signal);
    try {
      await start.waitFor(blocked.promise);
      owner.abort(ownerReason);
      await start.expectPending();
      expect(isStartAppAbort(failure)).toBe(false);

      resume.resolve();
      const error = await start.failure;
      if (order === "before") expect(error).toBe(failure);
      else expectAbort(error, true);
      expect(f.events).toEqual(["acquire 1", "acquire 2", "release 2", "release 1"]);
      expect(f.providerBuilds).toEqual([1, 2, 3]);
    } finally {
      resume.resolve();
    }
  }
);

test("a release defect reaches the owner even if the observer fails", async () => {
  const owner = new AbortController();
  const f = fixture({
    acquire: Effect.sync(() => owner.abort(ownerReason)),
    releaseDependency: Effect.die(new Error("private release failure")),
  });
  let observed = false;
  const result = startApp(f.entrypoint, {
    ...f.options,
    signal: owner.signal,
    observation: {
      historyLimit: 1,
      sink: {
        publish(record) {
          if (record.name === "provider.release.failed") {
            observed = true;
            throw new Error("private observer failure");
          }
        },
      },
    },
  });
  await expect(result).rejects.toSatisfy((error) => {
    expectAbort(error, true);
    return true;
  });
  expect(observed).toBe(true);
  expect(f.events).toEqual(["acquire 1", "acquire 2", "acquire 3", "release 3", "release 1"]);
});

test("pre-abort skips provider startup and a fresh start can reuse the entrypoint", async () => {
  const f = fixture();
  expectAbort(await startExpectingFailure(f, AbortSignal.abort(ownerReason)).failure, false);
  expect(f.providerBuilds).toEqual([]);
  expect(f.events).toEqual([]);

  const process = await startApp(f.entrypoint, f.options);
  await process.stop();
  expect(f.events).toEqual([
    "acquire 1",
    "acquire 2",
    "acquire 3",
    "acquire 4",
    "release 4",
    "release 3",
    "release 2",
    "release 1",
  ]);
});
