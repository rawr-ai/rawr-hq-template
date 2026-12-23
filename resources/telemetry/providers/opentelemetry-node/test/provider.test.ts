import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  context,
  createNoopMeter,
  metrics,
  propagation,
  TraceFlags,
  trace,
} from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator } from "@opentelemetry/core";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  type LogRecordExporter,
} from "@opentelemetry/sdk-logs";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  InstrumentType,
  MeterProvider,
} from "@opentelemetry/sdk-metrics";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { ORPCInstrumentation } from "@orpc/opentelemetry";
import { createRouterClient, os } from "@orpc/server";
import { getTracer } from "@orpc/shared";
import { Effect } from "effect";

import {
  acquireEnabledOpenTelemetryNode,
  makeOtlpExporters,
  makeOtlpHttpConfiguration,
  type OpenTelemetryNodeExporterSet,
} from "../enabled";
import {
  acquireOpenTelemetryNode,
  decodeOpenTelemetryNodeConfig,
  type EnabledOpenTelemetryNodeConfig,
} from "../index";

const zeroAccounting = Object.freeze({
  traces: Object.freeze({ successItems: 0, failureItems: 0 }),
  metrics: Object.freeze({ successItems: 0, failureItems: 0 }),
  logs: Object.freeze({ successItems: 0, failureItems: 0 }),
});

const hostileEnvironment = Object.freeze({
  OTEL_TRACES_SAMPLER: "always_off",
  OTEL_ATTRIBUTE_COUNT_LIMIT: "1",
  OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: "1",
  OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT: "1",
  OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT: "1",
  OTEL_SPAN_LINK_COUNT_LIMIT: "1",
  OTEL_SPAN_EVENT_COUNT_LIMIT: "1",
  OTEL_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT: "1",
  OTEL_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT: "1",
  OTEL_BSP_MAX_QUEUE_SIZE: "1",
  OTEL_BSP_MAX_EXPORT_BATCH_SIZE: "1",
  OTEL_BSP_SCHEDULE_DELAY: "1",
  OTEL_BLRP_MAX_QUEUE_SIZE: "1",
  OTEL_BLRP_MAX_EXPORT_BATCH_SIZE: "1",
  OTEL_BLRP_SCHEDULE_DELAY: "1",
  OTEL_EXPORTER_OTLP_ENDPOINT: "https://ambient.invalid",
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://ambient.invalid/traces",
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: "https://ambient.invalid/metrics",
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://ambient.invalid/logs",
  OTEL_EXPORTER_OTLP_HEADERS: "ambient=general",
  OTEL_EXPORTER_OTLP_TRACES_HEADERS: "ambient=traces",
  OTEL_EXPORTER_OTLP_METRICS_HEADERS: "ambient=metrics",
  OTEL_EXPORTER_OTLP_LOGS_HEADERS: "ambient=logs",
  OTEL_EXPORTER_OTLP_TIMEOUT: "1",
  OTEL_EXPORTER_OTLP_TRACES_TIMEOUT: "1",
  OTEL_EXPORTER_OTLP_METRICS_TIMEOUT: "1",
  OTEL_EXPORTER_OTLP_LOGS_TIMEOUT: "1",
  OTEL_EXPORTER_OTLP_COMPRESSION: "gzip",
  OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: "gzip",
  OTEL_EXPORTER_OTLP_METRICS_COMPRESSION: "gzip",
  OTEL_EXPORTER_OTLP_LOGS_COMPRESSION: "gzip",
  OTEL_EXPORTER_OTLP_CERTIFICATE: "/ambient/general-ca.pem",
  OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE: "/ambient/traces-ca.pem",
  OTEL_EXPORTER_OTLP_METRICS_CERTIFICATE: "/ambient/metrics-ca.pem",
  OTEL_EXPORTER_OTLP_LOGS_CERTIFICATE: "/ambient/logs-ca.pem",
  OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE: "/ambient/general-client.pem",
  OTEL_EXPORTER_OTLP_CLIENT_KEY: "/ambient/general-client.key",
  OTEL_EXPORTER_OTLP_TRACES_CLIENT_CERTIFICATE: "/ambient/traces-client.pem",
  OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY: "/ambient/traces-client.key",
  OTEL_EXPORTER_OTLP_METRICS_CLIENT_CERTIFICATE: "/ambient/metrics-client.pem",
  OTEL_EXPORTER_OTLP_METRICS_CLIENT_KEY: "/ambient/metrics-client.key",
  OTEL_EXPORTER_OTLP_LOGS_CLIENT_CERTIFICATE: "/ambient/logs-client.pem",
  OTEL_EXPORTER_OTLP_LOGS_CLIENT_KEY: "/ambient/logs-client.key",
  OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: "delta",
});

const selections = [
  ["traces"],
  ["logs"],
  ["metrics"],
  ["traces", "logs"],
  ["logs", "metrics"],
  ["traces", "metrics"],
  ["traces", "logs", "metrics"],
];

const enabledConfig = makeEnabledConfig();

function makeEnabledConfig() {
  return {
    enabled: true,
    processIdentity: {
      serviceName: "habitat-test",
      serviceVersion: "0.3.1",
      deploymentEnvironment: "test",
      processRole: "provider-conformance",
      processInstanceId: "process-1",
    },
    defaultAttributes: {
      "correlation.id": "correlation-1",
      authorization: "not-exported",
    },
    exportedAttributePaths: ["correlation.id", "authorization", "first", "second"],
    exportedNames: [
      "first",
      "second",
      "first-event",
      "second-event",
      "native-event",
      "native-transport",
      "native.operations",
      "provider-conformance",
      "provider.operations",
      "provider-failure",
      "provider.failures",
      "parent",
      "child",
      "provider.completed",
      "replacement-survives",
    ],
    exportedAttributeValues: { first: ["not-truncated"], second: ["also-retained"] },
    traces: {
      url: "https://telemetry.invalid/v1/traces",
      headers: { "x-habitat-signal": "traces" },
      timeoutMilliseconds: 100,
    },
    metrics: {
      url: "https://telemetry.invalid/v1/metrics",
      headers: { "x-habitat-signal": "metrics" },
      timeoutMilliseconds: 100,
    },
    logs: {
      url: "https://telemetry.invalid/v1/logs",
      headers: { "x-habitat-signal": "logs" },
      timeoutMilliseconds: 100,
    },
    metricExportIntervalMilliseconds: 1_000,
    constructionCleanupTimeoutMilliseconds: 100,
  } satisfies EnabledOpenTelemetryNodeConfig;
}

function deadline(): { readonly deadlineMonotonicMilliseconds: number } {
  return { deadlineMonotonicMilliseconds: performance.now() + 2_000 };
}

interface MemoryExporterFixture {
  readonly set: Required<OpenTelemetryNodeExporterSet>;
  readonly traces: InMemorySpanExporter;
  readonly metrics: InMemoryMetricExporter;
  readonly logs: InMemoryLogRecordExporter;
  readonly traceBatchSizes: number[];
  readonly logBatchSizes: number[];
}

function memoryExporters(): MemoryExporterFixture {
  const traces = new InMemorySpanExporter();
  const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const logExporter = new InMemoryLogRecordExporter();
  const traceBatchSizes: number[] = [];
  const logBatchSizes: number[] = [];
  const set: Required<OpenTelemetryNodeExporterSet> = {
    traces: {
      export: (spans, callback) => {
        traceBatchSizes.push(spans.length);
        traces.export(spans, callback);
      },
      forceFlush: () => traces.forceFlush(),
      shutdown: () => traces.shutdown(),
    },
    metrics: metricExporter,
    logs: {
      export: (records, callback) => {
        logBatchSizes.push(records.length);
        logExporter.export(records, callback);
      },
      forceFlush: () => logExporter.forceFlush(),
      shutdown: () => logExporter.shutdown(),
    },
  };
  return {
    set,
    traces,
    metrics: metricExporter,
    logs: logExporter,
    traceBatchSizes,
    logBatchSizes,
  };
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function withEnvironment(
  environment: Readonly<Record<string, string>>,
  run: () => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(environment)) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  try {
    await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

async function emitTechnicalLog(
  lease: Awaited<ReturnType<typeof acquireEnabledOpenTelemetryNode>>,
  eventName: string
): Promise<void> {
  await Effect.runPromise(
    lease.telemetry.emitTechnicalLog({
      severity: "info",
      eventName,
      message: "Provider conformance completed",
      attributes: { "correlation.id": "correlation-1" },
    })
  );
}

function installExternalTracing() {
  const tracer = new BasicTracerProvider();
  const manager = new AsyncLocalStorageContextManager().enable();
  expect(context.setGlobalContextManager(manager)).toBe(true);
  expect(
    propagation.setGlobalPropagator({
      fields: () => ["external"],
      inject: () => {},
      extract: (ctx) => ctx,
    })
  ).toBe(true);
  expect(trace.setGlobalTracerProvider(tracer)).toBe(true);
  const active = trace.getTracerProvider();
  const binding = new ORPCInstrumentation({ enabled: false });
  binding.enable();
  const original = getTracer();
  expect(original).toBeDefined();
  return {
    assertPreserved() {
      expect(getTracer()).toBe(original);
      expect(trace.getTracerProvider()).toBe(active);
      expect(propagation.fields()).toEqual(["external"]);
      trace.getTracer("external").startActiveSpan("control", (span) => {
        expect(trace.getActiveSpan()).toBe(span);
        span.end();
      });
    },
    async close() {
      binding.disable();
      trace.disable();
      propagation.disable();
      context.disable();
      await tracer.shutdown();
    },
  };
}

describe("OpenTelemetry Node provider", () => {
  test("decodes precisely the nonempty selections with an interval only for metrics", () => {
    const { traces, logs, metrics, metricExportIntervalMilliseconds, ...common } = enabledConfig;
    const metricsSelection = { metrics, metricExportIntervalMilliseconds };
    const validInputs = [
      { ...common, traces },
      { ...common, logs },
      { ...common, ...metricsSelection },
      { ...common, traces, logs },
      { ...common, logs, ...metricsSelection },
      { ...common, traces, ...metricsSelection },
      { ...common, traces, logs, ...metricsSelection },
    ] satisfies EnabledOpenTelemetryNodeConfig[];
    for (const input of validInputs) {
      const serialized = JSON.parse(JSON.stringify(input), (_, value) =>
        typeof value === "number" ? String(value) : value
      );
      expect(decodeOpenTelemetryNodeConfig(serialized)).toEqual(input);
    }

    for (const invalid of [
      common,
      { ...common, traces, metrics },
      { ...common, logs, metricExportIntervalMilliseconds },
      { ...common, logs, metrics, metricExportIntervalMilliseconds: 0 },
      {
        ...common,
        logs,
        metrics: { ...metrics, timeoutMilliseconds: 1_001 },
        metricExportIntervalMilliseconds,
      },
      { ...common, traces, metrics: null },
      { ...common, logs, log: logs },
      { ...common, logs: { ...logs, interval: 1_000 } },
      { enabled: false, processIdentity: common.processIdentity, traces },
      { enabled: false, processIdentity: common.processIdentity, metricExportIntervalMilliseconds },
    ]) {
      expect(() => decodeOpenTelemetryNodeConfig(invalid)).toThrow();
    }
    const equal = {
      ...common,
      metrics: { ...metrics, timeoutMilliseconds: metricExportIntervalMilliseconds },
      metricExportIntervalMilliseconds,
    };
    expect(decodeOpenTelemetryNodeConfig(equal)).toEqual(equal);
  });

  for (const selected of selections) {
    test(`exports only ${selected.join(" + ")} when every signal is written`, async () => {
      const received: { path: string; body: string }[] = [];
      const receiver = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          received.push({ path: new URL(request.url).pathname, body: await request.text() });
          return Response.json({});
        },
      });
      const base = "http://127.0.0.1:" + receiver.port;
      const {
        traces,
        metrics: meter,
        logs: logger,
        metricExportIntervalMilliseconds: interval,
        ...common
      } = enabledConfig;
      const tracing = selected.includes("traces");
      const logging = selected.includes("logs");
      const measuring = selected.includes("metrics");
      const config = decodeOpenTelemetryNodeConfig({
        ...common,
        ...(tracing && {
          traces: { ...traces, url: base + "/traces", timeoutMilliseconds: 1_000 },
        }),
        ...(logging && { logs: { ...logger, url: base + "/logs", timeoutMilliseconds: 1_000 } }),
        ...(measuring && {
          metrics: { ...meter, url: base + "/metrics", timeoutMilliseconds: 1_000 },
          metricExportIntervalMilliseconds: interval * 60,
        }),
      });
      const ambient = {
        ...hostileEnvironment,
        OTEL_EXPORTER_OTLP_ENDPOINT: base + "/ambient",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: base + "/ambient/traces",
        OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: base + "/ambient/metrics",
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: base + "/ambient/logs",
      };
      const external = tracing ? undefined : installExternalTracing();
      let traceId = "";
      let spanId = "";
      try {
        await withEnvironment(ambient, async () => {
          const lease = await Effect.runPromise(acquireOpenTelemetryNode({ config }));
          try {
            expect(lease.telemetry.availability).toBe("available");
            if (tracing) expect(getTracer()).toBeDefined();
            external?.assertPreserved();
            const tracer = trace.getTracer("native-transport");
            await tracer.startActiveSpan("parent", async (span) => {
              traceId = span.spanContext().traceId;
              spanId = span.spanContext().spanId;
              expect(trace.getActiveSpan()).toBe(span);
              metrics.getMeter("native-transport").createCounter("native.operations").add(2);
              logs.getLogger("native-transport").emit({ body: "secret-native-body" });
              await emitTechnicalLog(lease, "provider.completed");
              span.end();
            });
            const result = await Effect.runPromise(lease.telemetry.flush(deadline()));
            expect(result.outcome).toBe("flushed");
            expect(result.accounting).toEqual({
              traces: { successItems: tracing ? 1 : 0, failureItems: 0 },
              logs: { successItems: logging ? 2 : 0, failureItems: 0 },
              metrics: { successItems: measuring ? 1 : 0, failureItems: 0 },
            });
          } finally {
            const released = await Effect.runPromise(lease.release(deadline()));
            const repeated = await Effect.runPromise(lease.release(deadline()));
            expect(repeated).toBe(released);
          }
        });
        if (tracing) expect(getTracer()).toBeUndefined();
        external?.assertPreserved();
        expect(new Set(received.map(({ path }) => path))).toEqual(
          new Set(selected.map((signal) => "/" + signal))
        );
        expect(traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(spanId).toMatch(/^[0-9a-f]{16}$/);
        for (const { path, body } of received) {
          if (tracing && path === "/logs") {
            const batch = JSON.parse(body) as {
              resourceLogs: {
                scopeLogs: { logRecords: { traceId: string; spanId: string }[] }[];
              }[];
            };
            const records = batch.resourceLogs.flatMap(({ scopeLogs }) =>
              scopeLogs.flatMap(({ logRecords }) => logRecords)
            );
            expect(records).toHaveLength(2);
            for (const record of records) {
              expect(record.traceId).toBe(traceId);
              expect(record.spanId).toBe(spanId);
            }
          } else if (!tracing) {
            expect(body).not.toMatch(/"traceId"|"spanId"/);
            expect(body).not.toContain(traceId);
            expect(body).not.toContain(spanId);
          }
          expect(body).not.toContain("secret-native-body");
          expect(body).not.toContain("Provider conformance completed");
          expect(body).not.toContain("not-exported");
        }
      } finally {
        await external?.close();
        await receiver.stop(true);
      }
    });
  }

  test("tracing leaves external instruments intact and omitted log intake inert", async () => {
    const {
      metrics: _metrics,
      logs: _logs,
      metricExportIntervalMilliseconds: _cadence,
      ...config
    } = enabledConfig;
    const meter = new MeterProvider();
    const counter = meter.getMeter("external").createCounter("control");
    const measurements = spyOn(counter, "add");
    const foreignMeter = {
      getMeter: mock(() => ({ ...createNoopMeter(), createCounter: () => counter })),
    };
    const records = mock(() => {});
    const foreignLogger = { getLogger: mock(() => ({ emit: records, enabled: () => true })) };
    expect(metrics.setGlobalMeterProvider(foreignMeter)).toBe(true);
    expect(logs.setGlobalLoggerProvider(foreignLogger)).toBe(foreignLogger);
    try {
      const exporters = memoryExporters();
      const lease = await acquireEnabledOpenTelemetryNode(config, () => ({
        traces: exporters.set.traces,
        get metrics(): never {
          throw new Error("omitted metric exporter");
        },
        get logs(): never {
          throw new Error("omitted log exporter");
        },
      }));
      try {
        expect(lease.telemetry.availability).toBe("available");
        expect(metrics.getMeterProvider()).toBe(foreignMeter);
        expect(logs.getLoggerProvider()).toBe(foreignLogger);
        const loggerLookups = foreignLogger.getLogger.mock.calls.length;
        const meterLookups = foreignMeter.getMeter.mock.calls.length;
        const client = createRouterClient({ ping: os.handler(() => "pong") });
        expect(await client.ping()).toBe("pong");
        let reads = 0;
        await Effect.runPromise(
          lease.telemetry.emitTechnicalLog({
            severity: "info",
            eventName: "private",
            attributes: {},
            get message() {
              reads++;
              return "private";
            },
          })
        );
        await emitTechnicalLog(lease, "provider.completed");
        expect(reads).toBe(0);
        expect(foreignLogger.getLogger.mock.calls).toHaveLength(loggerLookups);
        expect(foreignMeter.getMeter.mock.calls).toHaveLength(meterLookups);
        expect(records).not.toHaveBeenCalled();
        expect(await Effect.runPromise(lease.telemetry.readDiagnostics())).toEqual([]);
        expect(measurements).not.toHaveBeenCalled();
      } finally {
        await Effect.runPromise(lease.release(deadline()));
      }
      logs.getLogger("control").emit({ body: "external control" });
      metrics.getMeter("control").createCounter("control").add(1);
      expect(records).toHaveBeenCalledTimes(1);
      expect(measurements).toHaveBeenCalledTimes(1);
    } finally {
      measurements.mockRestore();
      metrics.disable();
      logs.disable();
      await meter.shutdown();
    }
  });

  test("release retains every global replaced while the lease was active", async () => {
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => memoryExporters().set);
    expect(lease.telemetry.availability).toBe("available");
    logs.disable();
    metrics.disable();
    trace.disable();
    propagation.disable();
    context.disable();
    const replacement = installExternalTracing();
    const meter = new MeterProvider();
    const logger = new LoggerProvider();
    try {
      expect(metrics.setGlobalMeterProvider(meter)).toBe(true);
      expect(logs.setGlobalLoggerProvider(logger)).toBe(logger);
      await Effect.runPromise(lease.release(deadline()));
      replacement.assertPreserved();
      expect(logs.getLoggerProvider()).toBe(logger);
      expect(metrics.getMeterProvider()).toBe(meter);
    } finally {
      await Effect.runPromise(lease.release(deadline()));
      logs.disable();
      metrics.disable();
      await logger.shutdown();
      await meter.shutdown();
      await replacement.close();
    }
  });

  test("a selected log conflict rolls back the meter and preserves external tracing", async () => {
    const external = installExternalTracing();
    const logger = new LoggerProvider();
    expect(logs.setGlobalLoggerProvider(logger)).toBe(logger);
    try {
      const { traces: _traces, ...selected } = enabledConfig;
      const exporters = memoryExporters();
      const stopMetric = spyOn(exporters.metrics, "shutdown");
      const stopLog = spyOn(exporters.logs, "shutdown");
      const lease = await acquireEnabledOpenTelemetryNode(selected, () => ({
        logs: exporters.set.logs,
        metrics: exporters.set.metrics,
        get traces(): never {
          throw new Error("omitted trace exporter");
        },
      }));
      await Effect.runPromise(lease.release(deadline()));
      expect(lease.telemetry.availability).toBe("degraded");
      expect((await Effect.runPromise(lease.telemetry.readDiagnostics()))[0]?.code).toBe(
        "GLOBAL_TELEMETRY_OWNER_PRESENT"
      );
      external.assertPreserved();
      expect(logs.getLoggerProvider()).toBe(logger);
      expect(stopMetric).toHaveBeenCalledTimes(1);
      expect(stopLog).toHaveBeenCalledTimes(1);
      const control = new MeterProvider();
      expect(metrics.setGlobalMeterProvider(control)).toBe(true);
      metrics.disable();
      await control.shutdown();
    } finally {
      logs.disable();
      await logger.shutdown();
      await external.close();
    }
  });

  test("disjoint destinations still share a single acquisition claim", async () => {
    const {
      traces,
      logs,
      metrics: _metrics,
      metricExportIntervalMilliseconds: _cadence,
      ...common
    } = enabledConfig;
    const first = await acquireEnabledOpenTelemetryNode({ ...common, traces }, () => ({
      traces: memoryExporters().set.traces,
    }));
    try {
      expect(first.telemetry.availability).toBe("available");
      const owned = getTracer();
      const second = await acquireEnabledOpenTelemetryNode({ ...common, logs }, () => {
        throw new Error("a disjoint second lease reached construction");
      });
      await Effect.runPromise(second.release(deadline()));
      expect((await Effect.runPromise(second.telemetry.readDiagnostics()))[0]?.code).toBe(
        "PROVIDER_ALREADY_ACQUIRED"
      );
      expect(getTracer()).toBe(owned);
    } finally {
      await Effect.runPromise(first.release(deadline()));
    }
  });

  test("explains signal selection without attaching raw configuration to the error", () => {
    const { metricExportIntervalMilliseconds: _cadence, ...untimed } = enabledConfig;
    let error: unknown;
    try {
      decodeOpenTelemetryNodeConfig({
        ...untimed,
        metrics: { ...untimed.metrics, headers: { authorization: "private-token" } },
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toContain("at least one of traces, logs or metrics");
    expect(String(error)).toContain("metricExportIntervalMilliseconds");
    expect(String(error)).not.toContain("private-token");
    expect(error).not.toHaveProperty("cause");
  });

  test("refuses a foreign native oRPC configuration without constructing or disabling it", async () => {
    const foreign = new ORPCInstrumentation({ enabled: false });
    foreign.enable();
    const identity = getTracer();
    let constructions = 0;
    try {
      const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => {
        constructions++;
        return memoryExporters().set;
      });
      expect(lease.telemetry.availability).toBe("degraded");
      expect(constructions).toBe(0);
      await Effect.runPromise(lease.release(deadline()));
      expect(getTracer()).toBe(identity);
    } finally {
      foreign.disable();
    }
  });

  test("one enabled lease instruments a real native call and releases its exact configuration", async () => {
    const exporters = memoryExporters();
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    const owned = getTracer();
    try {
      expect(owned).toBeDefined();
      const client = createRouterClient({ ping: os.handler(() => "pong") });
      expect(await client.ping()).toBe("pong");
      await Effect.runPromise(lease.telemetry.flush(deadline()));
      expect(
        exporters.traces
          .getFinishedSpans()
          .some((span) => span.instrumentationScope.name === "@orpc/opentelemetry")
      ).toBe(true);
      const duplicate = await acquireEnabledOpenTelemetryNode(enabledConfig, () => {
        throw Error("duplicate constructed");
      });
      await Effect.runPromise(duplicate.release(deadline()));
      expect(getTracer()).toBe(owned);
    } finally {
      await Effect.runPromise(lease.release(deadline()));
    }
    expect(getTracer()).toBeUndefined();
  });

  test("release does not disable a replacement oRPC configuration", async () => {
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => memoryExporters().set);
    const owned = getTracer();
    const replacementExporter = new InMemorySpanExporter();
    const replacementProvider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(replacementExporter)],
    });
    const foreign = new ORPCInstrumentation({ enabled: false });
    foreign.setTracerProvider(replacementProvider);
    try {
      expect(owned).toBeDefined();
      foreign.enable();
      const replacement = getTracer();
      expect(replacement).toBeDefined();
      expect(replacement).not.toBe(owned);
      await Effect.runPromise(lease.release(deadline()));
      expect(getTracer()).toBe(replacement);
      const client = createRouterClient({ ping: os.handler(() => "pong") });
      expect(await client.ping()).toBe("pong");
      await replacementProvider.forceFlush();
      expect(replacementExporter.getFinishedSpans()).toContainEqual(
        expect.objectContaining({
          instrumentationScope: expect.objectContaining({ name: "@orpc/opentelemetry" }),
        })
      );
    } finally {
      await Effect.runPromise(lease.release(deadline()));
      foreign.disable();
      await replacementProvider.shutdown();
    }
  });

  test("a foreign configuration appearing during construction survives partial rollback", async () => {
    const foreign = new ORPCInstrumentation({ enabled: false });
    const exporters = memoryExporters();
    let shutdowns = 0;
    const shutdown = exporters.set.traces.shutdown.bind(exporters.set.traces);
    exporters.set.traces.shutdown = async () => {
      shutdowns++;
      await shutdown();
    };
    let lease: Awaited<ReturnType<typeof acquireEnabledOpenTelemetryNode>> | undefined;
    try {
      lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => {
        foreign.enable();
        return exporters.set;
      });
      const identity = getTracer();
      expect(lease.telemetry.availability).toBe("degraded");
      expect(shutdowns).toBe(1);
      expect(identity).toBeDefined();
      await Effect.runPromise(lease.release(deadline()));
      expect(getTracer()).toBe(identity);
    } finally {
      if (lease) await Effect.runPromise(lease.release(deadline()));
      foreign.disable();
    }
  });
  test("decodes only explicit HTTP(S) endpoint configuration", () => {
    expect(enabledConfig.enabled).toBe(true);
    expect(() =>
      decodeOpenTelemetryNodeConfig({
        ...enabledConfig,
        traces: { ...enabledConfig.traces, url: "grpc://collector.invalid/v1/traces" },
      })
    ).toThrow();
    expect(() =>
      decodeOpenTelemetryNodeConfig({
        ...enabledConfig,
        metrics: { headers: {}, timeoutMilliseconds: 100 },
      })
    ).toThrow();
    expect(() =>
      decodeOpenTelemetryNodeConfig({
        ...enabledConfig,
        surplus: true,
      })
    ).toThrow();
  });

  test("keeps configuration closed through conversion without mutating its input", () => {
    const source = { ...enabledConfig, metricExportIntervalMilliseconds: "1000" };
    const config = decodeOpenTelemetryNodeConfig(source);
    expect(config).toEqual(enabledConfig);
    expect(config.processIdentity).not.toBe(source.processIdentity);
    expect(source.metricExportIntervalMilliseconds).toBe("1000");

    for (const invalid of [
      { ...source, traces: { ...source.traces, surplus: true } },
      { ...source, processIdentity: { ...source.processIdentity, surplus: true } },
      { enabled: false, processIdentity: source.processIdentity, surplus: true },
    ]) {
      expect(() => decodeOpenTelemetryNodeConfig(invalid)).toThrow();
    }
  });

  test("constructs zero vendor topology and records zero callback items while disabled", async () => {
    const lease = await Effect.runPromise(
      acquireOpenTelemetryNode({
        config: decodeOpenTelemetryNodeConfig({
          enabled: false,
          processIdentity: enabledConfig.processIdentity,
        }),
      })
    );
    await Effect.runPromise(
      lease.telemetry.emitTechnicalLog({
        severity: "info",
        eventName: "disabled.noop",
        message: "Disabled telemetry stays inert",
        attributes: {},
      })
    );

    expect(lease.telemetry.availability).toBe("disabled");
    expect(await Effect.runPromise(lease.telemetry.readExportCallbackAccounting())).toEqual(
      zeroAccounting
    );
    expect(await Effect.runPromise(lease.telemetry.readDiagnostics())).toEqual([]);
    expect(await Effect.runPromise(lease.release(deadline()))).toEqual({
      outcome: "flushed",
      accounting: zeroAccounting,
      diagnostics: [],
    });
  });

  test("ignores a hostile OTEL environment across native defaults and OTLP HTTP settings", async () => {
    await withEnvironment(hostileEnvironment, async () => {
      const configurations = [enabledConfig.traces, enabledConfig.metrics, enabledConfig.logs];
      for (const configured of configurations) {
        const exact = makeOtlpHttpConfiguration(configured);
        expect(exact.url).toBe(configured.url);
        expect(await exact.headers()).toEqual({
          "x-habitat-signal": configured.headers["x-habitat-signal"],
          "Content-Type": "application/json",
        });
        const transportHeaders = await exact.headers();
        transportHeaders["User-Agent"] = "native-transport";
        transportHeaders["x-habitat-signal"] = "changed-by-transport";
        expect(await exact.headers()).toEqual({
          "x-habitat-signal": configured.headers["x-habitat-signal"],
          "Content-Type": "application/json",
        });
        expect(configured.headers).not.toHaveProperty("User-Agent");
        expect(exact.timeoutMillis).toBe(configured.timeoutMilliseconds);
        expect(exact.concurrencyLimit).toBe(30);
        expect(exact.compression).toBe("none");
        const agent = await exact.agentFactory("https:");
        expect(agent).toHaveProperty("options.keepAlive", true);
        expect(agent).not.toHaveProperty("options.ca");
        expect(agent).not.toHaveProperty("options.cert");
        expect(agent).not.toHaveProperty("options.key");
        agent.destroy();
      }

      const otlpExporters = makeOtlpExporters(enabledConfig);
      if (!otlpExporters.metrics || !otlpExporters.logs || !otlpExporters.traces) {
        throw new Error("Expected all three configured exporters");
      }
      try {
        expect(otlpExporters.metrics.selectAggregationTemporality?.(InstrumentType.COUNTER)).toBe(
          AggregationTemporality.CUMULATIVE
        );
      } finally {
        await Promise.all([
          otlpExporters.logs.shutdown(),
          otlpExporters.metrics.shutdown(),
          otlpExporters.traces.shutdown(),
        ]);
      }

      const exporters = memoryExporters();
      const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
      expect(lease.telemetry.availability).toBe("available");
      const tracer = trace.getTracer("hostile-environment");
      const first = tracer.startSpan("first", {
        attributes: { first: "not-truncated", second: "also-retained" },
        links: [
          {
            context: {
              traceId: "1".repeat(32),
              spanId: "1".repeat(16),
              traceFlags: TraceFlags.SAMPLED,
            },
            attributes: { first: 1, second: 2 },
          },
          {
            context: {
              traceId: "2".repeat(32),
              spanId: "2".repeat(16),
              traceFlags: TraceFlags.SAMPLED,
            },
            attributes: { first: 1, second: 2 },
          },
        ],
      });
      first.addEvent("first-event", { first: 1, second: 2 });
      first.addEvent("second-event", { first: 1, second: 2 });
      first.end();
      tracer.startSpan("second").end();
      await emitTechnicalLog(lease, "hostile.first");
      await emitTechnicalLog(lease, "hostile.second");

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(exporters.traceBatchSizes).toEqual([]);
      expect(exporters.logBatchSizes).toEqual([]);

      await Effect.runPromise(lease.telemetry.flush(deadline()));
      const exportedFirst = exporters.traces
        .getFinishedSpans()
        .find((span) => span.name === "first");
      expect(exportedFirst?.attributes).toEqual({
        first: "not-truncated",
        second: "also-retained",
      });
      expect(exportedFirst?.events).toHaveLength(2);
      expect(exportedFirst?.events[0]?.attributes).toEqual({ first: 1, second: 2 });
      expect(exportedFirst?.links).toHaveLength(2);
      expect(exportedFirst?.links[0]?.attributes).toEqual({ first: 1, second: 2 });
      expect(exporters.traceBatchSizes).toEqual([2]);
      expect(exporters.logBatchSizes).toEqual([2]);
      await Effect.runPromise(lease.release(deadline()));
    });
  });

  test("sends explicit native OTLP JSON on all signals and contains an HTTP failure", async () => {
    const received: {
      readonly path: string;
      readonly headers: Headers;
      readonly body: string;
    }[] = [];
    let failLogs = false;
    const collector = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        received.push({ path, headers: new Headers(request.headers), body: await request.text() });
        return Response.json({}, { status: failLogs && path === "/v1/logs" ? 400 : 200 });
      },
    });
    const endpoint = "http://127.0.0.1:" + collector.port;
    const config: EnabledOpenTelemetryNodeConfig = {
      ...enabledConfig,
      traces: {
        ...enabledConfig.traces,
        url: endpoint + "/v1/traces",
        timeoutMilliseconds: 1_000,
      },
      metrics: {
        ...enabledConfig.metrics,
        url: endpoint + "/v1/metrics",
        timeoutMilliseconds: 1_000,
      },
      logs: { ...enabledConfig.logs, url: endpoint + "/v1/logs", timeoutMilliseconds: 1_000 },
      metricExportIntervalMilliseconds: 5_000,
    };
    try {
      await withEnvironment(hostileEnvironment, async () => {
        const lease = await acquireEnabledOpenTelemetryNode(config);
        try {
          expect(lease.telemetry.availability).toBe("available");
          trace.getTracer("native-transport").startSpan("native-transport").end();
          metrics.getMeter("native-transport").createCounter("native.operations").add(1);
          await emitTechnicalLog(lease, "native.transport");
          const flush = await Effect.runPromise(lease.telemetry.flush(deadline()));
          expect(flush.outcome).toBe("flushed");
          expect(flush.accounting).toEqual({
            traces: { successItems: 1, failureItems: 0 },
            metrics: { successItems: 1, failureItems: 0 },
            logs: { successItems: 1, failureItems: 0 },
          });
          for (const [signal, resourceKey] of [
            ["traces", "resourceSpans"],
            ["metrics", "resourceMetrics"],
            ["logs", "resourceLogs"],
          ] as const) {
            const requests = received.filter((request) => request.path === "/v1/" + signal);
            expect(requests).toHaveLength(1);
            const request = requests[0]!;
            expect(request.headers.get("x-habitat-signal")).toBe(signal);
            expect(request.headers.get("content-type")).toBe("application/json");
            expect(request.headers.get("content-encoding")).toBeNull();
            expect(request.headers.get("user-agent")).toBeTruthy();
            expect(request.headers.get("ambient")).toBeNull();
            expect(JSON.parse(request.body)).toHaveProperty(resourceKey);
            expect(request.body).not.toContain("otel.sdk.exporter.");
          }

          failLogs = true;
          await emitTechnicalLog(lease, "native.transport.failed");
          const rejected = await Effect.runPromise(lease.telemetry.flush(deadline()));
          expect(rejected.outcome).toBe("degraded");
          expect(rejected.accounting.logs).toEqual({ successItems: 1, failureItems: 1 });
          expect(rejected.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
            "LOG_EXPORT_FAILED"
          );
        } finally {
          await Effect.runPromise(lease.release(deadline()));
        }
      });
    } finally {
      await collector.stop(true);
    }
  });

  test("retries an admitted transient response and stops on a permanent failure", async () => {
    const attempts: string[] = [];
    const receiver = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        attempts.push(await request.text());
        if (attempts.length === 1) {
          return new Response("rejected_detail", { status: 503, headers: { "retry-after": "0" } });
        }
        return Response.json({}, { status: attempts.length === 2 ? 200 : 400 });
      },
    });
    const endpoint = {
      headers: {},
      url: "http://127.0.0.1:" + receiver.port + "/v1/logs",
      timeoutMilliseconds: 1_500,
    };
    try {
      const lease = await acquireEnabledOpenTelemetryNode({
        ...enabledConfig,
        traces: endpoint,
        logs: endpoint,
        metrics: endpoint,
        metricExportIntervalMilliseconds: 5_000,
      });
      try {
        await emitTechnicalLog(lease, "first-event");
        const recovered = await Effect.runPromise(lease.telemetry.flush(deadline()));
        expect(recovered.accounting.logs).toEqual({ successItems: 1, failureItems: 0 });
        expect(attempts).toHaveLength(2);
        expect(attempts[0]).toBe(attempts[1]);
        expect(attempts[0]).toContain("first-event");
        await emitTechnicalLog(lease, "second-event");
        const failed = await Effect.runPromise(lease.telemetry.flush(deadline()));
        expect(failed.accounting.logs).toEqual({ successItems: 1, failureItems: 1 });
        expect(attempts).toHaveLength(3);
        expect(attempts[2]).toContain("second-event");
      } finally {
        await Effect.runPromise(lease.release(deadline()));
      }
      expect(attempts).toHaveLength(3);
    } finally {
      await receiver.stop(true);
    }
  });

  test("exports correlated native signals and counts every cumulative callback presentation", async () => {
    const exporters = memoryExporters();
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    expect(lease.telemetry.availability).toBe("available");

    const tracer = trace.getTracer("provider-conformance");
    const counter = metrics.getMeter("provider-conformance").createCounter("provider.operations");
    await tracer.startActiveSpan("parent", async (parent) => {
      parent.addEvent("native-event", { "correlation.id": "correlation-1" });
      await Promise.resolve();
      tracer.startActiveSpan("child", (child) => child.end());
      counter.add(1, { "correlation.id": "correlation-1" });
      await Effect.runPromise(
        lease.telemetry.emitTechnicalLog({
          severity: "info",
          eventName: "provider.completed",
          message: "Provider conformance completed",
          attributes: {
            "correlation.id": "correlation-1",
            authorization: "must-not-export",
          },
        })
      );
      parent.end();
    });

    const firstFlush = await Effect.runPromise(lease.telemetry.flush(deadline()));
    const spans = exporters.traces.getFinishedSpans();
    const parent = spans.find((span) => span.name === "parent");
    const child = spans.find((span) => span.name === "child");
    const records = exporters.logs.getFinishedLogRecords();

    expect(spans).toHaveLength(2);
    expect(parent?.events.map((event) => event.name)).toContain("native-event");
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(records).toHaveLength(1);
    expect(records[0]?.instrumentationScope.name).toBe("@habitat-ai/sdk/telemetry");
    expect(records[0]?.spanContext?.traceId).toBe(parent?.spanContext().traceId);
    expect(records[0]?.attributes["correlation.id"]).toBe("correlation-1");
    expect(records[0]?.attributes.authorization).toBeUndefined();
    expect(exporters.metrics.getMetrics()).toHaveLength(1);
    expect(firstFlush.accounting).toEqual({
      traces: { successItems: 2, failureItems: 0 },
      metrics: { successItems: 1, failureItems: 0 },
      logs: { successItems: 1, failureItems: 0 },
    });

    const secondFlush = await Effect.runPromise(lease.telemetry.flush(deadline()));
    expect(secondFlush.accounting).toEqual({
      traces: { successItems: 2, failureItems: 0 },
      metrics: { successItems: 2, failureItems: 0 },
      logs: { successItems: 1, failureItems: 0 },
    });
    await Effect.runPromise(lease.release(deadline()));
  });

  test("restricts selected text to declared key and value pairs even when a different key admits it", async () => {
    const exporters = memoryExporters();
    const lease = await acquireEnabledOpenTelemetryNode(
      {
        ...enabledConfig,
        exportedAttributePaths: [
          "correlation.id",
          "first",
          "second",
          "exception.message",
          "error.type",
        ],
        exportedAttributeValues: {
          first: ["reviewed"],
          "exception.message": ["reviewed"],
          "error.type": ["reviewed"],
        },
      },
      () => exporters.set
    );
    try {
      const tracer = trace.getTracer("provider-conformance");
      tracer
        .startSpan("first", {
          attributes: {
            "correlation.id": "correlation-1",
            first: "reviewed",
            second: "reviewed",
            "exception.message": "reviewed",
            "error.type": "reviewed",
          },
        })
        .end();
      tracer
        .startSpan("second", {
          attributes: { "correlation.id": "overridden", first: true, second: 37 },
        })
        .end();
      await Effect.runPromise(lease.telemetry.flush(deadline()));
      expect(exporters.traces.getFinishedSpans().map((span) => span.attributes)).toEqual([
        { "correlation.id": "correlation-1", first: "reviewed" },
        { first: true, second: 37 },
      ]);
    } finally {
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("a recovered exception and its log keep context without exporting caller text", async () => {
    const exporters = memoryExporters();
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    const native = Object.assign(new Error("marker_message"), {
      code: "marker_code",
      stack: "marker_stack",
    });
    try {
      const tracer = trace.getTracerProvider().getTracer("marker_scope", "marker_version", {
        schemaUrl: "marker_schema",
      });
      const logger = logs.getLogger("marker_logger", "marker_version");
      const spanId = tracer.startActiveSpan("marker_span", (span) => {
        span.recordException(native);
        span.addEvent("marker_event", { first: "marker_field", second: 7 });
        span.setAttribute("first", "marker_override");
        span.setAttribute("second", "also-retained");
        logger.emit({
          severityNumber: 17,
          severityText: "marker_severity",
          eventName: "marker_log",
          body: { nested: ["marker_body"] },
          attributes: { first: "marker_attr", "exception.type": native.code },
        });
        span.setStatus({ code: 1 });
        span.end();
        return span.spanContext().spanId;
      });
      await Effect.runPromise(lease.telemetry.flush(deadline()));
      const [span] = exporters.traces.getFinishedSpans();
      const [log] = exporters.logs.getFinishedLogRecords();
      expect(span?.status).toEqual({ code: 1 });
      expect(span?.attributes).toEqual({ second: "also-retained" });
      expect(span?.events[0]).toMatchObject({
        name: "exception",
        attributes: { "exception.type": "unknown" },
      });
      expect(span?.events[1]?.attributes).toEqual({ second: 7 });
      expect(span?.spanContext().spanId).toBe(spanId);
      expect(log?.spanContext?.spanId).toBe(spanId);
      expect(log?.severityNumber).toBe(17);
      expect(log?.body).toBeUndefined();
      expect(JSON.stringify({ span, log })).not.toContain("marker_");
      expect(native.message).toBe("marker_message");
      expect(native.stack).toBe("marker_stack");
      expect(native.code).toBe("marker_code");
    } finally {
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("selects measurement dimensions before aggregating and exporting metrics", async () => {
    const exporters = memoryExporters();
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    try {
      const meter = metrics.getMeter("provider-conformance", "marker_version");
      const counter = meter.createCounter("provider.operations", {
        description: "marker_description",
      });
      counter.add(2, { first: "marker_a", second: 5 });
      counter.add(3, { first: "marker_b", second: 5 });
      meter.createCounter("marker_hidden").add(1);
      const flush = await Effect.runPromise(lease.telemetry.flush(deadline()));
      const batches = exporters.metrics.getMetrics();
      expect(batches).toHaveLength(1);
      expect(JSON.stringify(batches)).not.toContain("marker_");
      const items = batches.flatMap((batch) => batch.scopeMetrics.flatMap((s) => s.metrics));
      expect(items).toHaveLength(1);
      expect(items[0]?.dataPoints).toMatchObject([{ attributes: { second: 5 }, value: 5 }]);
      expect(flush.accounting.metrics).toEqual({ successItems: 1, failureItems: 0 });
    } finally {
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("awaits the native log exporter flush and retains its rejection without losing callback accounting", async () => {
    const exporters = memoryExporters();
    const started = deferred();
    const gate = deferred();
    let flushCalls = 0;
    let shutdowns = 0;
    const nativeShutdown = exporters.logs.shutdown.bind(exporters.logs);
    exporters.logs.forceFlush = async () => {
      flushCalls++;
      if (flushCalls === 1) {
        started.resolve();
        await gate.promise;
        throw new Error("PROBE_PRIVATE_FLUSH_REJECTION");
      }
    };
    exporters.logs.shutdown = async () => {
      shutdowns++;
      await nativeShutdown();
    };
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    try {
      await emitTechnicalLog(lease, "native.flush.failed");
      let completed = false;
      const flushing = Effect.runPromise(lease.telemetry.flush(deadline())).then((result) => {
        completed = true;
        return result;
      });
      await started.promise;
      expect(completed).toBe(false);
      gate.resolve();

      const failed = await flushing;
      expect(failed.outcome).toBe("degraded");
      expect(failed.accounting.logs).toEqual({ successItems: 1, failureItems: 0 });
      expect(failed.diagnostics.map((diagnostic) => diagnostic.code)).toContain("LOG_FLUSH_FAILED");

      await emitTechnicalLog(lease, "native.flush.recovered");
      const recovered = await Effect.runPromise(lease.telemetry.flush(deadline()));
      expect(recovered.accounting.logs).toEqual({ successItems: 2, failureItems: 0 });
      expect(flushCalls).toBe(2);
      const released = await Effect.runPromise(lease.release(deadline()));
      expect(released.outcome).toBe("degraded");
      const read = await Effect.runPromise(lease.telemetry.readDiagnostics());
      for (const diagnostics of [
        failed.diagnostics,
        recovered.diagnostics,
        released.diagnostics,
        read,
      ]) {
        expect(diagnostics).toContainEqual({
          stage: "flush",
          code: "LOG_FLUSH_FAILED",
          detail: "OpenTelemetry Node provider operation failed and was contained",
        });
        expect(JSON.stringify(diagnostics)).not.toContain("PROBE_PRIVATE_FLUSH_REJECTION");
      }
      expect(shutdowns).toBe(1);
      expect(await Effect.runPromise(lease.release(deadline()))).toBe(released);
    } finally {
      gate.resolve();
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("release drains logs admitted during a pending manual flush", async () => {
    const exporters = memoryExporters();
    const started = deferred();
    const gate = deferred();
    let shutdowns = 0;
    const shutdown = exporters.logs.shutdown.bind(exporters.logs);
    exporters.logs.shutdown = async () => {
      shutdowns++;
      await shutdown();
    };
    exporters.logs.forceFlush = async () => {
      started.resolve();
      await gate.promise;
    };
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    try {
      await emitTechnicalLog(lease, "manual");
      const first = Effect.runPromise(lease.telemetry.flush(deadline()));
      await started.promise;
      await emitTechnicalLog(lease, "second");
      const release = Effect.runPromise(lease.release(deadline()));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const premature = shutdowns;
      gate.resolve();
      await first;
      const result = await release;
      expect(result.outcome).toBe("flushed");
      expect(result.accounting.logs).toEqual({ successItems: 2, failureItems: 0 });
      expect(exporters.logBatchSizes).toEqual([1, 1]);
      expect(premature).toBe(0);
      expect(shutdowns).toBe(1);
    } finally {
      gate.resolve();
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("bounds a stalled native log flush by the caller's monotonic deadline", async () => {
    const exporters = memoryExporters();
    const started = deferred();
    const gate = deferred();
    const shutdown = exporters.logs.shutdown.bind(exporters.logs);
    let shutdowns = 0;
    exporters.logs.shutdown = async () => {
      shutdowns++;
      await shutdown();
    };
    exporters.logs.forceFlush = () => {
      started.resolve();
      return gate.promise;
    };
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    try {
      await emitTechnicalLog(lease, "native.flush.stalled");
      const flushing = Effect.runPromise(
        lease.telemetry.flush({ deadlineMonotonicMilliseconds: performance.now() + 250 })
      );
      await started.promise;
      const result = await flushing;
      expect(result.outcome).toBe("deadline-exceeded");
      expect(result.accounting.logs).toEqual({ successItems: 1, failureItems: 0 });
      const released = await Effect.runPromise(
        lease.release({ deadlineMonotonicMilliseconds: performance.now() + 250 })
      );
      expect(released.outcome).toBe("deadline-exceeded");
      expect(shutdowns).toBe(1);
    } finally {
      gate.resolve();
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("release drains logs after an earlier caller and native logger flush timeout", async () => {
    const exporters = memoryExporters();
    const started = deferred();
    const gate = deferred();
    let flushCalls = 0;
    exporters.logs.forceFlush = async () => {
      if (flushCalls++ === 0) {
        started.resolve();
        await gate.promise;
      }
    };
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    // Exercise the native provider wrapper timeout without waiting for its default 30 seconds.
    const forceFlush = LoggerProvider.prototype.forceFlush;
    let wrapperSettled: Promise<void> | undefined;
    const wrapper = spyOn(LoggerProvider.prototype, "forceFlush").mockImplementation(function (
      this: LoggerProvider
    ) {
      const flush = forceFlush.call(this, { timeoutMillis: 20 });
      wrapperSettled ??= flush.catch(() => undefined);
      return flush;
    });
    try {
      await emitTechnicalLog(lease, "slow.first");
      const first = Effect.runPromise(
        lease.telemetry.flush({ deadlineMonotonicMilliseconds: performance.now() })
      );
      await started.promise;
      await emitTechnicalLog(lease, "slow.second");
      expect((await first).outcome).toBe("deadline-exceeded");
      await wrapperSettled;

      const release = Effect.runPromise(lease.release(deadline()));
      const premature = await Promise.race([
        release.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
      ]);
      expect(premature).toBe(false);
      gate.resolve();
      const released = await release;
      expect(released.outcome).toBe("flushed");
      expect(released.accounting.logs).toEqual({ successItems: 2, failureItems: 0 });
      expect(exporters.logBatchSizes).toEqual([1, 1]);
    } finally {
      gate.resolve();
      wrapper.mockRestore();
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("a pending manual drain reports failure when an expired release starts shutdown", async () => {
    const exporters = memoryExporters();
    const started = deferred();
    const gate = deferred();
    const shutdown = exporters.logs.shutdown.bind(exporters.logs);
    let shutdowns = 0;
    exporters.logs.shutdown = async () => {
      shutdowns++;
      await shutdown();
    };
    exporters.logs.forceFlush = () => {
      started.resolve();
      return gate.promise;
    };
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    try {
      await emitTechnicalLog(lease, "slow.first");
      const first = Effect.runPromise(lease.telemetry.flush(deadline()));
      await started.promise;
      await emitTechnicalLog(lease, "slow.second");
      const second = Effect.runPromise(lease.telemetry.flush(deadline()));
      const released = await Effect.runPromise(
        lease.release({ deadlineMonotonicMilliseconds: performance.now() })
      );
      expect(released.outcome).toBe("deadline-exceeded");
      expect(shutdowns).toBe(1);
      gate.resolve();
      await first;
      const pending = await second;
      expect(pending.outcome).toBe("degraded");
      expect(pending.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
        "LOG_FLUSH_FAILED"
      );
    } finally {
      gate.resolve();
      await Effect.runPromise(lease.release(deadline()));
    }
  });

  test("groups callback items under exporter failure without changing observed work", async () => {
    const exporters = memoryExporters();
    await Promise.all([
      exporters.traces.shutdown(),
      exporters.metrics.shutdown(),
      exporters.logs.shutdown(),
    ]);
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    expect(lease.telemetry.availability).toBe("available");

    trace.getTracer("provider-failure").startActiveSpan("still-succeeds", (span) => span.end());
    metrics.getMeter("provider-failure").createCounter("provider.failures").add(1);
    await emitTechnicalLog(lease, "export.failed");

    const flush = await Effect.runPromise(lease.telemetry.flush(deadline()));
    expect(flush.outcome).toBe("degraded");
    expect(flush.accounting).toEqual({
      traces: { successItems: 0, failureItems: 1 },
      metrics: { successItems: 0, failureItems: 1 },
      logs: { successItems: 0, failureItems: 1 },
    });
    expect(flush.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining(["LOG_EXPORT_FAILED", "METRIC_EXPORT_FAILED", "TRACE_EXPORT_FAILED"])
    );
    await Effect.runPromise(lease.release(deadline()));
  });

  test("refuses duplicate acquisition before construction and keeps degraded intake uncounted", async () => {
    const exporters = memoryExporters();
    const first = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    let duplicateFactoryCalls = 0;
    const duplicate = await acquireEnabledOpenTelemetryNode(enabledConfig, () => {
      duplicateFactoryCalls += 1;
      return memoryExporters().set;
    });
    await emitTechnicalLog(duplicate, "degraded.noop");

    expect(first.telemetry.availability).toBe("available");
    expect(duplicate.telemetry.availability).toBe("degraded");
    expect(duplicateFactoryCalls).toBe(0);
    expect(await Effect.runPromise(duplicate.telemetry.readExportCallbackAccounting())).toEqual(
      zeroAccounting
    );
    expect((await Effect.runPromise(duplicate.telemetry.readDiagnostics()))[0]?.code).toBe(
      "PROVIDER_ALREADY_ACQUIRED"
    );
    await Effect.runPromise(duplicate.release(deadline()));
    await Effect.runPromise(first.release(deadline()));
  });

  test("releases every incomplete constructor owner", async () => {
    let traceShutdowns = 0;
    let metricShutdowns = 0;
    const partialTrace = new InMemorySpanExporter();
    const partialMetric = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const traceShutdown = partialTrace.shutdown.bind(partialTrace);
    const metricShutdown = partialMetric.shutdown.bind(partialMetric);
    partialTrace.shutdown = async () => {
      traceShutdowns += 1;
      await traceShutdown();
    };
    partialMetric.shutdown = async () => {
      metricShutdowns += 1;
      await metricShutdown();
    };
    const partial = await acquireEnabledOpenTelemetryNode(enabledConfig, () => {
      const candidate: OpenTelemetryNodeExporterSet = {
        traces: partialTrace,
        metrics: partialMetric,
        get logs(): LogRecordExporter {
          throw new Error("construction fixture");
        },
      };
      return candidate;
    });

    expect(partial.telemetry.availability).toBe("degraded");
    expect(getTracer()).toBeUndefined();
    expect(traceShutdowns).toBe(1);
    expect(metricShutdowns).toBe(1);
    await Effect.runPromise(partial.release(deadline()));
  });

  test("rolls back a late global conflict before gated cleanup can yield", async () => {
    const foreignLoggerProvider = new LoggerProvider();
    expect(logs.setGlobalLoggerProvider(foreignLoggerProvider)).toBe(foreignLoggerProvider);
    const exporters = memoryExporters();
    const cleanupStarted = deferred();
    const cleanupGate = deferred();
    const logShutdown = exporters.logs.shutdown.bind(exporters.logs);
    exporters.logs.shutdown = () => {
      cleanupStarted.resolve();
      return cleanupGate.promise.then(logShutdown);
    };

    const acquisition = acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);
    await cleanupStarted.promise;

    const replacementContext = new AsyncLocalStorageContextManager().enable();
    const replacementPropagator = new CompositePropagator({ propagators: [] });
    const replacementTracerProvider = new BasicTracerProvider();
    const replacementMeterProvider = new MeterProvider();
    expect(context.setGlobalContextManager(replacementContext)).toBe(true);
    expect(propagation.setGlobalPropagator(replacementPropagator)).toBe(true);
    expect(trace.setGlobalTracerProvider(replacementTracerProvider)).toBe(true);
    const replacementGlobalTracerProvider = trace.getTracerProvider();
    expect(metrics.setGlobalMeterProvider(replacementMeterProvider)).toBe(true);

    cleanupGate.resolve();
    const lease = await acquisition;
    expect(lease.telemetry.availability).toBe("degraded");
    expect((await Effect.runPromise(lease.telemetry.readDiagnostics()))[0]?.code).toBe(
      "GLOBAL_TELEMETRY_OWNER_PRESENT"
    );
    expect(trace.getTracerProvider()).toBe(replacementGlobalTracerProvider);
    expect(metrics.getMeterProvider()).toBe(replacementMeterProvider);
    expect(context.setGlobalContextManager(replacementContext)).toBe(false);
    expect(propagation.setGlobalPropagator(replacementPropagator)).toBe(false);

    await Effect.runPromise(lease.release(deadline()));
    metrics.disable();
    await replacementMeterProvider.shutdown();
    trace.disable();
    await replacementTracerProvider.shutdown();
    propagation.disable();
    context.disable();
    logs.disable();
    await foreignLoggerProvider.shutdown();
  });

  test("unregisters at release start so a replacement survives stalled old work", async () => {
    const firstExporters = memoryExporters();
    const shutdownStarted = deferred();
    const shutdownGate = deferred();
    const logShutdown = firstExporters.logs.shutdown.bind(firstExporters.logs);
    firstExporters.logs.shutdown = () => {
      shutdownStarted.resolve();
      return shutdownGate.promise.then(logShutdown);
    };
    const first = await acquireEnabledOpenTelemetryNode(enabledConfig, () => firstExporters.set);

    const releasing = Effect.runPromise(first.release(deadline()));
    await shutdownStarted.promise;
    const replacementExporters = memoryExporters();
    const replacement = await acquireEnabledOpenTelemetryNode(
      enabledConfig,
      () => replacementExporters.set
    );
    expect(replacement.telemetry.availability).toBe("available");
    await emitTechnicalLog(first, "closed.noop");
    expect(await Effect.runPromise(first.telemetry.readExportCallbackAccounting())).toEqual(
      zeroAccounting
    );

    shutdownGate.resolve();
    await releasing;
    trace.getTracer("replacement").startSpan("replacement-survives").end();
    await Effect.runPromise(replacement.telemetry.flush(deadline()));
    expect(replacementExporters.traces.getFinishedSpans().map((span) => span.name)).toEqual([
      "replacement-survives",
    ]);
    await Effect.runPromise(replacement.release(deadline()));
  });

  test("releases signal providers in reverse order exactly once", async () => {
    const exporters = memoryExporters();
    const shutdowns: string[] = [];
    const wrapShutdown = <Exporter extends { shutdown(): Promise<void> }>(
      name: string,
      exporter: Exporter
    ): void => {
      const shutdown = exporter.shutdown.bind(exporter);
      exporter.shutdown = async () => {
        shutdowns.push(name);
        await shutdown();
      };
    };
    wrapShutdown("trace", exporters.traces);
    wrapShutdown("metric", exporters.metrics);
    wrapShutdown("log", exporters.logs);
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);

    const first = await Effect.runPromise(lease.release(deadline()));
    const second = await Effect.runPromise(lease.release(deadline()));

    expect(first.outcome).toBe("flushed");
    expect(second).toBe(first);
    expect(shutdowns).toEqual(["log", "metric", "trace"]);
  });

  test("shares the first release deadline while attempting every shutdown", async () => {
    const exporters = memoryExporters();
    const shutdowns: string[] = [];
    const wrapShutdown = <Exporter extends { shutdown(): Promise<void> }>(
      name: string,
      exporter: Exporter
    ): void => {
      const shutdown = exporter.shutdown.bind(exporter);
      exporter.shutdown = async () => {
        shutdowns.push(name);
        await shutdown();
      };
    };
    wrapShutdown("trace", exporters.traces);
    wrapShutdown("metric", exporters.metrics);
    wrapShutdown("log", exporters.logs);
    const lease = await acquireEnabledOpenTelemetryNode(enabledConfig, () => exporters.set);

    const first = await Effect.runPromise(
      lease.release({ deadlineMonotonicMilliseconds: performance.now() - 1 })
    );
    const second = await Effect.runPromise(lease.release(deadline()));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(first.outcome).toBe("deadline-exceeded");
    expect(second).toBe(first);
    expect(shutdowns.sort()).toEqual(["log", "metric", "trace"]);
  });
});
