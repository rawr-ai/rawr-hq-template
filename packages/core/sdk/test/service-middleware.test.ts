import {
  type Attributes,
  type AttributeValue,
  type Exception,
  type Link,
  type Span,
  type SpanContext,
  type SpanStatus,
  type TimeInput,
  trace,
} from "@opentelemetry/api";
import { createRouterClient, os } from "@orpc/server";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createAnalyticsMiddlewareCallback,
  createObservabilityMiddlewareCallback,
  procedureMetadata,
} from "../src/service";

type Entry = {
  event: string;
  payload: Record<string, unknown>;
};

type TestContext = {
  marker: string;
  deps: {
    analytics: {
      track(event: string, payload?: Record<string, unknown>): void;
    };
    logger: {
      info(event: string, payload?: Record<string, unknown>): void;
      error(event: string, payload?: Record<string, unknown>): void;
    };
  };
};

const metadataDefaults = {
  idempotent: true,
  domain: "fixture",
  audience: "test",
  entity: "service",
} satisfies Parameters<typeof procedureMetadata>[0];

const middlewareBase = os.$context<TestContext>();

class RecordingSpan implements Span {
  readonly attributes: Attributes = {};

  spanContext(): SpanContext {
    return {
      traceId: "1".repeat(32),
      spanId: "2".repeat(16),
      traceFlags: 1,
    };
  }

  setAttribute(key: string, value: AttributeValue): this {
    this.attributes[key] = value;
    return this;
  }

  setAttributes(attributes: Attributes): this {
    Object.assign(this.attributes, attributes);
    return this;
  }

  addEvent(_name: string, _attributesOrStartTime?: Attributes | TimeInput): this {
    return this;
  }

  addLink(_link: Link): this {
    return this;
  }

  addLinks(_links: Link[]): this {
    return this;
  }

  setStatus(_status: SpanStatus): this {
    return this;
  }

  updateName(_name: string): this {
    return this;
  }

  end(_endTime?: TimeInput): void {}

  isRecording(): boolean {
    return true;
  }

  recordException(_exception: Exception, _time?: TimeInput): void {}
}

describe("Habitat service middleware", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("overlays procedure metadata while preserving the host context", async () => {
    const analyticsEntries: Entry[] = [];
    const logEntries: Entry[] = [];
    const context: TestContext = {
      marker: "host-context",
      deps: {
        analytics: {
          track(event, payload = {}) {
            analyticsEntries.push({ event, payload });
          },
        },
        logger: {
          info(event, payload = {}) {
            logEntries.push({ event, payload });
          },
          error(event, payload = {}) {
            logEntries.push({ event, payload });
          },
        },
      },
    };
    const base = middlewareBase
      .use(
        middlewareBase.middleware(
          createObservabilityMiddlewareCallback(metadataDefaults, {
            logFields: ({ context: current }) => ({ marker: current.marker }),
          })
        )
      )
      .use(
        middlewareBase.middleware(
          createAnalyticsMiddlewareCallback(metadataDefaults, {
            payload: ({ context: current, meta }) => ({
              marker: current.marker,
              entity: meta.entity,
            }),
          })
        )
      );
    const client = createRouterClient(
      {
        nested: {
          execute: base
            .meta(procedureMetadata({ idempotent: false, entity: "operation" }))
            .handler(({ context: current }) => current.marker),
        },
      },
      { context }
    );

    await expect(client.nested.execute()).resolves.toBe("host-context");
    expect(analyticsEntries).toEqual([
      {
        event: "orpc.procedure",
        payload: {
          app: "fixture",
          path: "nested.execute",
          outcome: "success",
          marker: "host-context",
          entity: "operation",
        },
      },
    ]);
    expect(logEntries).toHaveLength(1);
    expect(logEntries[0]).toMatchObject({
      event: "fixture.procedure",
      payload: {
        outcome: "success",
        path: "nested.execute",
        idempotent: false,
        entity: "operation",
        marker: "host-context",
      },
    });
  });

  test("defaults telemetry attributes to Habitat and accepts a Rawr namespace", async () => {
    const context: TestContext = {
      marker: "service-field",
      deps: {
        analytics: { track() {} },
        logger: { info() {}, error() {} },
      },
    };
    const createClient = (attributeNamespace?: string) => {
      const base = middlewareBase.use(
        middlewareBase.middleware(
          createObservabilityMiddlewareCallback(metadataDefaults, {
            ...(attributeNamespace ? { attributeNamespace } : {}),
            spanAttributes: ({ context: current }) => ({ marker: current.marker }),
          })
        )
      );

      return createRouterClient(
        {
          nested: {
            execute: base.meta(procedureMetadata({ idempotent: false })).handler(() => "ready"),
          },
        },
        { context }
      );
    };
    const activeSpan = vi.spyOn(trace, "getActiveSpan");
    const habitatSpan = new RecordingSpan();
    activeSpan.mockReturnValue(habitatSpan);

    await expect(createClient().nested.execute()).resolves.toBe("ready");
    expect(habitatSpan.attributes).toMatchObject({
      "habitat.orpc.path": "nested.execute",
      "habitat.orpc.idempotent": false,
      "habitat.orpc.domain": "fixture",
      "habitat.orpc.audience": "test",
      "habitat.fixture.marker": "service-field",
    });

    const rawrSpan = new RecordingSpan();
    activeSpan.mockReturnValue(rawrSpan);

    await expect(createClient("rawr").nested.execute()).resolves.toBe("ready");
    expect(rawrSpan.attributes).toMatchObject({
      "rawr.orpc.path": "nested.execute",
      "rawr.orpc.idempotent": false,
      "rawr.orpc.domain": "fixture",
      "rawr.orpc.audience": "test",
      "rawr.fixture.marker": "service-field",
    });
    expect(rawrSpan.attributes).not.toHaveProperty("habitat.orpc.path");
    expect(rawrSpan.attributes).not.toHaveProperty("habitat.fixture.marker");
  });

  test("does not replace either procedure outcome when analytics delivery fails", async () => {
    const failure = new Error("procedure failure");
    const context: TestContext = {
      marker: "host-context",
      deps: {
        analytics: {
          track() {
            throw new Error("analytics unavailable");
          },
        },
        logger: {
          info() {},
          error() {
            throw new Error("logger unavailable");
          },
        },
      },
    };
    const base = middlewareBase.use(
      middlewareBase.middleware(createAnalyticsMiddlewareCallback(metadataDefaults))
    );
    const client = createRouterClient(
      {
        succeed: base.handler(() => "ready"),
        fail: base.handler(() => {
          throw failure;
        }),
      },
      { context }
    );

    await expect(client.succeed()).resolves.toBe("ready");
    await expect(client.fail()).rejects.toBe(failure);
  });

  test("does not replace either procedure outcome when observability fails", async () => {
    const failure = new Error("procedure failure");
    const context: TestContext = {
      marker: "host-context",
      deps: {
        analytics: { track() {} },
        logger: {
          info() {
            throw new Error("logger unavailable");
          },
          error() {
            throw new Error("logger unavailable");
          },
        },
      },
    };
    const base = middlewareBase.use(
      middlewareBase.middleware(
        createObservabilityMiddlewareCallback(metadataDefaults, {
          logFields() {
            throw new Error("fields unavailable");
          },
        })
      )
    );
    const client = createRouterClient(
      {
        succeed: base.handler(() => "ready"),
        fail: base.handler(() => {
          throw failure;
        }),
      },
      { context }
    );

    await expect(client.succeed()).resolves.toBe("ready");
    await expect(client.fail()).rejects.toBe(failure);
  });

  function createObserverHarness(
    hooks: Parameters<
      typeof createObservabilityMiddlewareCallback<
        TestContext,
        typeof metadataDefaults,
        { denied: string }
      >
    >[1]
  ) {
    const order: string[] = [];
    const payload = { ok: true, id: 1 };
    const failure = Object.assign(new Error("procedure boom"), {
      code: "CONFLICT",
      status: 409,
    });
    const policyEvents = { denied: "fixture.denied" };
    const context: TestContext = {
      marker: "host-context",
      deps: {
        analytics: { track() {} },
        logger: {
          info() {
            order.push("logger.info");
          },
          error() {
            order.push("logger.error");
          },
        },
      },
    };
    const base = middlewareBase.use(
      middlewareBase.middleware(
        createObservabilityMiddlewareCallback(metadataDefaults, {
          policyEvents,
          ...hooks,
        })
      )
    );
    const client = createRouterClient(
      {
        succeed: base.meta(procedureMetadata({ idempotent: true })).handler(() => payload),
        fail: base.meta(procedureMetadata({ idempotent: false })).handler(() => {
          throw failure;
        }),
      },
      { context }
    );

    return { client, context, failure, order, payload, policyEvents };
  }

  function nextTurn(): Promise<void> {
    return new Promise((resolve) => {
      setImmediate(resolve);
    });
  }

  test("preserves hook arguments, order, and outcome identities across healthy and synchronously throwing hooks", async () => {
    const span = new RecordingSpan();
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(span);

    let startArgs: unknown;
    let successArgs: unknown;
    let errorArgs: unknown;
    const healthy = createObserverHarness({
      onStart(args) {
        healthy.order.push("onStart");
        startArgs = args;
      },
      onSuccess(args) {
        healthy.order.push("onSuccess");
        successArgs = args;
      },
      onError(args) {
        healthy.order.push("onError");
        errorArgs = args;
      },
    });

    await expect(healthy.client.succeed()).resolves.toBe(healthy.payload);
    expect(healthy.order).toEqual(["onStart", "onSuccess", "logger.info"]);
    expect(startArgs).toMatchObject({
      span,
      context: healthy.context,
      path: ["succeed"],
      pathLabel: "succeed",
    });
    expect(successArgs).toMatchObject({
      span,
      context: healthy.context,
      path: ["succeed"],
      pathLabel: "succeed",
    });

    healthy.order.length = 0;
    await expect(healthy.client.fail()).rejects.toBe(healthy.failure);
    expect(healthy.order).toEqual(["onStart", "onError", "logger.error"]);
    expect(errorArgs).toMatchObject({
      span,
      context: healthy.context,
      path: ["fail"],
      pathLabel: "fail",
      policyEvents: healthy.policyEvents,
      error: {
        code: "CONFLICT",
        status: 409,
        errorName: "Error",
        errorMessage: "procedure boom",
      },
    });

    const throwing = createObserverHarness({
      onStart() {
        throwing.order.push("onStart");
        throw new Error("sync onStart failure");
      },
      onSuccess() {
        throwing.order.push("onSuccess");
        throw new Error("sync onSuccess failure");
      },
      onError() {
        throwing.order.push("onError");
        throw new Error("sync onError failure");
      },
    });

    await expect(throwing.client.succeed()).resolves.toBe(throwing.payload);
    expect(throwing.order).toEqual(["onStart", "onSuccess", "logger.info"]);

    throwing.order.length = 0;
    await expect(throwing.client.fail()).rejects.toBe(throwing.failure);
    expect(throwing.order).toEqual(["onStart", "onError", "logger.error"]);
  });

  test("contains immediate and deferred asynchronous rejections from onStart, onSuccess, and onError", async () => {
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      const successDeferred = Promise.withResolvers<void>();
      const errorDeferred = Promise.withResolvers<void>();
      const harness = createObserverHarness({
        onStart() {
          harness.order.push("onStart");
          return Promise.reject(new Error("async onStart failure")) as unknown as void;
        },
        async onSuccess() {
          harness.order.push("onSuccess");
          await successDeferred.promise;
        },
        async onError() {
          harness.order.push("onError");
          await errorDeferred.promise;
        },
      });

      await expect(harness.client.succeed()).resolves.toBe(harness.payload);
      expect(harness.order).toEqual(["onStart", "onSuccess", "logger.info"]);

      harness.order.length = 0;
      await expect(harness.client.fail()).rejects.toBe(harness.failure);
      expect(harness.order).toEqual(["onStart", "onError", "logger.error"]);

      successDeferred.reject(new Error("deferred onSuccess failure"));
      errorDeferred.reject(new Error("deferred onError failure"));
      await nextTurn();

      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  test("never awaits pending advisory hooks before settling procedure outcomes", async () => {
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      const startSuccessDeferred = Promise.withResolvers<void>();
      const startFailureDeferred = Promise.withResolvers<void>();
      const successDeferred = Promise.withResolvers<void>();
      const errorDeferred = Promise.withResolvers<void>();
      let startCalls = 0;
      let startReleased = false;
      let successReleased = false;
      let errorReleased = false;

      const harness = createObserverHarness({
        async onStart() {
          startCalls += 1;
          if (startCalls === 1) {
            await startSuccessDeferred.promise;
            startReleased = true;
          } else {
            await startFailureDeferred.promise;
          }
        },
        async onSuccess() {
          await successDeferred.promise;
          successReleased = true;
        },
        async onError() {
          await errorDeferred.promise;
          errorReleased = true;
        },
      });

      await expect(harness.client.succeed()).resolves.toBe(harness.payload);
      expect(startReleased).toBe(false);
      expect(successReleased).toBe(false);

      startSuccessDeferred.resolve();
      successDeferred.reject(new Error("late pending success rejection"));

      await expect(harness.client.fail()).rejects.toBe(harness.failure);
      expect(errorReleased).toBe(false);

      startFailureDeferred.reject(new Error("late pending start rejection"));
      errorDeferred.reject(new Error("late pending error rejection"));
      await nextTurn();

      expect(startReleased).toBe(true);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });
});
