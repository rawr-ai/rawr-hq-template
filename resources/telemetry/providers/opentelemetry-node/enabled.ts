import type {
  EmitTechnicalLogInput,
  FlushTelemetryInput,
  FlushTelemetryResult,
  TelemetryResource,
} from "@habitat-ai/resource-telemetry";
import {
  context,
  diag,
  metrics,
  ProxyTracerProvider,
  propagation,
  ROOT_CONTEXT,
  trace,
} from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import {
  AggregationTemporalityPreference,
  OTLPMetricExporterBase,
} from "@opentelemetry/exporter-metrics-otlp-http";
import {
  CompressionAlgorithm,
  createOtlpNetworkExportDelegate,
  OTLPExporterBase,
} from "@opentelemetry/otlp-exporter-base";
import {
  createOtlpHttpExporterMetrics,
  httpAgentFactoryFromOptions,
} from "@opentelemetry/otlp-exporter-base/node-http";
import {
  type IExportLogsServiceResponse,
  type IExportMetricsServiceResponse,
  type IExportTraceServiceResponse,
  type ISerializer,
  JsonLogsSerializer,
  JsonMetricsSerializer,
  JsonTraceSerializer,
  LogsExporterMetricsHelper,
  MetricsExporterMetricsHelper,
  TraceExporterMetricsHelper,
} from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  type LogRecordExporter,
  type ReadableLogRecord,
} from "@opentelemetry/sdk-logs";
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
  type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  type ReadableSpan,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import {
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from "@opentelemetry/semantic-conventions/incubating";
import { ORPCInstrumentation } from "@orpc/opentelemetry";
import { getTracer } from "@orpc/shared";
import { Effect } from "effect";

import { constructionDiagnostic, makeDegradedOpenTelemetryNodeLease } from "./degraded.js";
import { makeExportPolicy } from "./export-policy.js";
import {
  accountingLogExporter,
  accountingMetricExporter,
  accountingSpanExporter,
} from "./exporters.js";
import type { EnabledOpenTelemetryNodeConfig, OpenTelemetryNodeLease } from "./index.js";
import {
  containPartialConstruction,
  flushOwners,
  type LifecycleOwner,
  releaseRuntime,
  type TelemetryRuntimeLifecycle,
} from "./lifecycle.js";
import {
  diagnosticsSnapshot,
  exportCallbackAccountingSnapshot,
  makeTelemetryRecordState,
  recordDiagnostic,
  retainDiagnostic,
  type TelemetryRecordState,
} from "./neutral.js";
import { emitTechnicalLog, selectFlatAttributes } from "./records.js";
import { bindRpcSpans } from "./rpc-http.js";
import { rpcSpans } from "./rpc-spans.js";
import { ExportLifetime, makeTransport } from "./transport.js";

const DEFAULT_ATTRIBUTE_COUNT_LIMIT = 128;
const DEFAULT_ATTRIBUTE_VALUE_LENGTH_LIMIT = Number.POSITIVE_INFINITY;
const DEFAULT_SPAN_LINK_COUNT_LIMIT = 128;
const DEFAULT_SPAN_EVENT_COUNT_LIMIT = 128;
const DEFAULT_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT = 128;
const DEFAULT_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT = 128;
const DEFAULT_BATCH_MAX_QUEUE_SIZE = 2_048;
const DEFAULT_BATCH_MAX_EXPORT_SIZE = 512;
const DEFAULT_BATCH_SCHEDULE_DELAY_MILLISECONDS = 5_000;
const DEFAULT_PROVIDER_FORCE_FLUSH_TIMEOUT_MILLISECONDS = 30_000;
const DEFAULT_OTLP_CONCURRENCY_LIMIT = 30;
const JSON_CONTENT_TYPE = "application/json";

/** Provider-private native exporter seam used only by focused conformance tests. */
export interface OpenTelemetryNodeExporterSet {
  readonly traces: SpanExporter;
  readonly metrics: PushMetricExporter;
  readonly logs: LogRecordExporter;
}

/** Provider-private factory used only to install native in-memory exporters in tests. */
export type OpenTelemetryNodeExporterFactory = (
  config: EnabledOpenTelemetryNodeConfig,
  lifetime: ExportLifetime
) => Partial<OpenTelemetryNodeExporterSet>;

/** Exact provider-owned OTLP HTTP configuration exposed only to focused provider tests. */
export interface OpenTelemetryNodeOtlpHttpConfiguration {
  readonly url: string;
  readonly headers: () => Promise<Record<string, string>>;
  readonly timeoutMillis: number;
  readonly concurrencyLimit: number;
  readonly compression: "none";
  readonly agentFactory: ReturnType<typeof httpAgentFactoryFromOptions>;
}

interface EnabledRuntime extends TelemetryRuntimeLifecycle {
  readonly lifetime: ExportLifetime;
  readonly unregisterOwners: (() => void)[];
  readonly flushOwners: LifecycleOwner[];
  readonly shutdownOwners: LifecycleOwner[];
}

interface SignalProviders {
  readonly tracerProvider: NodeTracerProvider | undefined;
  readonly meterProvider: MeterProvider | undefined;
  readonly loggerProvider: LoggerProvider | undefined;
}

let enabledAcquisitionClaimed = false;

/** Acquires one enabled native topology or returns a degraded neutral lease. */
export async function acquireEnabledOpenTelemetryNode(
  config: EnabledOpenTelemetryNodeConfig,
  createExporters: OpenTelemetryNodeExporterFactory = makeOtlpExporters
): Promise<OpenTelemetryNodeLease> {
  if (enabledAcquisitionClaimed) {
    return makeDegradedOpenTelemetryNodeLease(
      config,
      constructionDiagnostic("PROVIDER_ALREADY_ACQUIRED")
    );
  }
  if (config.traces !== undefined && getTracer() !== undefined) {
    return makeDegradedOpenTelemetryNodeLease(
      config,
      constructionDiagnostic("GLOBAL_TELEMETRY_OWNER_PRESENT")
    );
  }
  enabledAcquisitionClaimed = true;
  const releaseClaim = (): void => {
    enabledAcquisitionClaimed = false;
  };
  const runtime: EnabledRuntime = {
    lifetime: new ExportLifetime(),
    unregisterOwners: [],
    flushOwners: [],
    shutdownOwners: [],
  };

  let failureCode = "GLOBAL_TELEMETRY_OWNER_PRESENT";
  try {
    const state = makeTelemetryRecordState();
    const providers = constructProviders(config, state, runtime, createExporters);
    if (registerRuntime(providers, runtime.unregisterOwners)) {
      return makeEnabledLease(config, runtime, state, releaseClaim, providers);
    }
  } catch {
    failureCode = "PROVIDER_CONSTRUCTION_FAILED";
  }

  runtime.lifetime.close();
  await containPartialConstruction(runtime, config.constructionCleanupTimeoutMilliseconds);
  return makeDegradedOpenTelemetryNodeLease(
    config,
    constructionDiagnostic(failureCode),
    releaseClaim
  );
}

function constructProviders(
  config: EnabledOpenTelemetryNodeConfig,
  state: TelemetryRecordState,
  runtime: EnabledRuntime,
  createExporters: OpenTelemetryNodeExporterFactory
): SignalProviders {
  const raw = createExporters(config, runtime.lifetime);
  const { traces, metrics: metricDestination, logs: logDestination } = config;
  const span = traces && trackExporter(() => raw.traces, "TRACE_SHUTDOWN_FAILED", runtime);
  const metric =
    metricDestination && trackExporter(() => raw.metrics, "METRIC_SHUTDOWN_FAILED", runtime);
  const log = logDestination && trackExporter(() => raw.logs, "LOG_SHUTDOWN_FAILED", runtime);
  // Read every selected exporter before failing so an injected set can release
  // its other exporters even when one getter threw.
  if ((traces && !span) || (metricDestination && !metric) || (logDestination && !log)) {
    throw new Error("Could not acquire all selected telemetry exporters");
  }

  const policy = makeExportPolicy(config);
  const processIdentity = config.processIdentity;
  const defaults = selectFlatAttributes(config.exportedAttributePaths, config.defaultAttributes);
  const resource = resourceFromAttributes({
    ...defaults,
    [ATTR_SERVICE_NAME]: processIdentity.serviceName,
    ...(processIdentity.serviceVersion === undefined
      ? {}
      : { [ATTR_SERVICE_VERSION]: processIdentity.serviceVersion }),
    ...(processIdentity.deploymentEnvironment === undefined
      ? {}
      : { [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: processIdentity.deploymentEnvironment }),
    [ATTR_SERVICE_INSTANCE_ID]: processIdentity.processInstanceId,
    "habitat.process.role": processIdentity.processRole,
  });

  let tracerProvider: NodeTracerProvider | undefined;
  let meterProvider: MeterProvider | undefined;
  let loggerProvider: LoggerProvider | undefined;

  if (traces && span) {
    const processor = new BatchSpanProcessor(accountingSpanExporter(span.exporter, state, policy), {
      exportTimeoutMillis: traces.timeoutMilliseconds,
      maxQueueSize: DEFAULT_BATCH_MAX_QUEUE_SIZE,
      maxExportBatchSize: DEFAULT_BATCH_MAX_EXPORT_SIZE,
      scheduledDelayMillis: DEFAULT_BATCH_SCHEDULE_DELAY_MILLISECONDS,
    });
    span.delegateShutdown(processor);
    const provider = new NodeTracerProvider({
      resource,
      sampler: new ParentBasedSampler({ root: new AlwaysOnSampler() }),
      forceFlushTimeoutMillis: DEFAULT_PROVIDER_FORCE_FLUSH_TIMEOUT_MILLISECONDS,
      generalLimits: {
        attributeCountLimit: DEFAULT_ATTRIBUTE_COUNT_LIMIT,
        attributeValueLengthLimit: DEFAULT_ATTRIBUTE_VALUE_LENGTH_LIMIT,
      },
      spanLimits: {
        attributeCountLimit: DEFAULT_ATTRIBUTE_COUNT_LIMIT,
        attributeValueLengthLimit: DEFAULT_ATTRIBUTE_VALUE_LENGTH_LIMIT,
        linkCountLimit: DEFAULT_SPAN_LINK_COUNT_LIMIT,
        eventCountLimit: DEFAULT_SPAN_EVENT_COUNT_LIMIT,
        attributePerEventCountLimit: DEFAULT_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT,
        attributePerLinkCountLimit: DEFAULT_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT,
      },
      spanProcessors: [processor],
    });
    span.delegateShutdown(provider);
    runtime.flushOwners.unshift({ code: "TRACE_FLUSH_FAILED", run: () => provider.forceFlush() });
    tracerProvider = provider;
  }

  if (metricDestination && metric) {
    const reader = new PeriodicExportingMetricReader({
      exporter: accountingMetricExporter(metric.exporter, state, policy),
      exportIntervalMillis: config.metricExportIntervalMilliseconds,
      exportTimeoutMillis: metricDestination.timeoutMilliseconds,
    });
    metric.delegateShutdown(reader);
    const provider = new MeterProvider({
      resource,
      readers: [reader],
      views: [{ instrumentName: "*", attributesProcessors: [{ process: policy.attributes }] }],
    });
    metric.delegateShutdown(provider);
    runtime.flushOwners.unshift({ code: "METRIC_FLUSH_FAILED", run: () => provider.forceFlush() });
    meterProvider = provider;
  }

  if (logDestination && log) {
    const processor = new BatchLogRecordProcessor({
      exporter: accountingLogExporter(log.exporter, state, policy),
      exportTimeoutMillis: logDestination.timeoutMilliseconds,
      maxQueueSize: DEFAULT_BATCH_MAX_QUEUE_SIZE,
      maxExportBatchSize: DEFAULT_BATCH_MAX_EXPORT_SIZE,
      scheduledDelayMillis: DEFAULT_BATCH_SCHEDULE_DELAY_MILLISECONDS,
    });
    log.delegateShutdown(processor);
    const provider = new LoggerProvider({
      resource,
      logRecordLimits: {
        attributeCountLimit: DEFAULT_ATTRIBUTE_COUNT_LIMIT,
        attributeValueLengthLimit: DEFAULT_ATTRIBUTE_VALUE_LENGTH_LIMIT,
      },
      processors: [processor],
    });
    // The provider's timeout can settle before the native processor's drain completes.
    // Serialize actual processor drains and share the next drain until it starts.
    let logFlushTail = Promise.resolve();
    let queuedLogFlush: Promise<void> | undefined;
    let logShutdownStarted = false;
    const flushLogs = () => {
      if (queuedLogFlush !== undefined) return queuedLogFlush;
      const drain = logFlushTail.then(() => {
        queuedLogFlush = undefined;
        if (logShutdownStarted) throw new Error("Log shutdown started before the pending drain");
        return processor.forceFlush();
      });
      queuedLogFlush = drain;
      logFlushTail = drain.catch(() => undefined);
      return drain;
    };
    log.delegateShutdown({
      shutdown: () => {
        logShutdownStarted = true;
        return provider.shutdown();
      },
    });
    runtime.flushOwners.unshift({ code: "LOG_FLUSH_FAILED", run: flushLogs });
    loggerProvider = provider;
  }

  return { tracerProvider, meterProvider, loggerProvider };
}

interface ShutdownOwner {
  shutdown(): Promise<void>;
}

function trackExporter<Exporter extends ShutdownOwner>(
  acquire: () => Exporter | undefined,
  code: string,
  runtime: EnabledRuntime
) {
  try {
    const exporter = acquire();
    if (exporter === undefined) return undefined;
    // Upgrade the shutdown owner only after its constructor returns.
    let owner: ShutdownOwner = exporter;
    runtime.shutdownOwners.unshift({ code, run: () => owner.shutdown() });
    return {
      exporter,
      delegateShutdown(next: ShutdownOwner) {
        owner = next;
      },
    };
  } catch {
    return undefined;
  }
}

function registerRuntime(
  { tracerProvider, meterProvider, loggerProvider }: SignalProviders,
  unregisterOwners: (() => void)[]
): boolean {
  if (tracerProvider !== undefined) {
    if (getTracer() !== undefined) return false;
    const contextManager = new AsyncLocalStorageContextManager();
    const probe = ROOT_CONTEXT.setValue(Symbol(), true);
    unregisterOwners.unshift(() => {
      // The public API can run a context, but does not expose the manager.
      let disabled = false;
      try {
        let owned = false;
        context.with(probe, () => {
          owned = contextManager.active() === probe;
        });
        if (owned) {
          context.disable();
          disabled = true;
        }
      } finally {
        if (!disabled) contextManager.disable();
      }
    });
    if (!context.setGlobalContextManager(contextManager.enable())) return false;

    const propagator = new OwnedPropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
    });
    unregisterOwners.unshift(() => {
      if (propagator.isGlobal()) propagation.disable();
    });
    if (!propagation.setGlobalPropagator(propagator)) return false;

    if (!trace.setGlobalTracerProvider(tracerProvider)) return false;
    const installed = trace.getTracerProvider();
    unregisterOwners.unshift(() => {
      if (trace.getTracerProvider() !== installed) return;
      if (installed instanceof ProxyTracerProvider && installed.getDelegate() !== tracerProvider)
        return;
      trace.disable();
    });
  }

  if (meterProvider !== undefined) {
    unregisterOwners.unshift(() => {
      if (metrics.getMeterProvider() === meterProvider) metrics.disable();
    });
    if (!metrics.setGlobalMeterProvider(meterProvider)) return false;
  }

  if (loggerProvider !== undefined) {
    unregisterOwners.unshift(() => {
      if (logs.getLoggerProvider() === loggerProvider) logs.disable();
    });
    if (logs.setGlobalLoggerProvider(loggerProvider) !== loggerProvider) return false;
  }

  if (tracerProvider !== undefined) {
    const instrumentation = new ORPCInstrumentation({ enabled: false });
    if (getTracer() !== undefined) return false;
    instrumentation.enable();
    const installed = getTracer();
    unregisterOwners.unshift(() => {
      if (installed !== undefined && getTracer() === installed) instrumentation.disable();
    });
  }

  return true;
}

class OwnedPropagator extends CompositePropagator {
  private fieldsRead = false;

  override fields(): string[] {
    this.fieldsRead = true;
    return super.fields();
  }

  isGlobal(): boolean {
    // The public API has no propagator getter. Check which instance answered.
    this.fieldsRead = false;
    propagation.fields();
    return this.fieldsRead;
  }
}

function makeEnabledLease(
  config: EnabledOpenTelemetryNodeConfig,
  runtime: EnabledRuntime,
  state: TelemetryRecordState,
  releaseClaim: () => void,
  { loggerProvider, tracerProvider }: SignalProviders
): OpenTelemetryNodeLease {
  let intakeOpen = true;
  let releasePromise: Promise<FlushTelemetryResult> | undefined;
  const logger = loggerProvider?.getLogger("@habitat-ai/sdk/telemetry");
  const readLogContext = config.traces === undefined ? () => ROOT_CONTEXT : () => context.active();
  const configuredDefaults = selectFlatAttributes(
    config.exportedAttributePaths,
    config.defaultAttributes
  );

  const telemetry: TelemetryResource = Object.freeze({
    processIdentity: config.processIdentity,
    availability: "available",
    emitTechnicalLog: (input: EmitTechnicalLogInput) =>
      Effect.sync(() => {
        if (!intakeOpen || logger === undefined) return;
        try {
          emitTechnicalLog(
            logger,
            configuredDefaults,
            config.exportedAttributePaths,
            input,
            readLogContext()
          );
        } catch {
          retainDiagnostic(state, recordDiagnostic("technical-log", "TECHNICAL_LOG_EMIT_FAILED"));
        }
      }),
    readExportCallbackAccounting: () => Effect.sync(() => exportCallbackAccountingSnapshot(state)),
    readDiagnostics: () => Effect.sync(() => diagnosticsSnapshot(state)),
    flush: (input: FlushTelemetryInput) =>
      Effect.promise(() =>
        releasePromise === undefined
          ? flushOwners(runtime.flushOwners, input, state)
          : releasePromise
      ),
  });

  if (tracerProvider) {
    const spans = rpcSpans(tracerProvider.getTracer("@habitat-ai/sdk/telemetry"));
    runtime.unregisterOwners.unshift(bindRpcSpans(telemetry, spans));
  }

  return Object.freeze({
    telemetry,
    release: (input: FlushTelemetryInput) =>
      Effect.promise(() => {
        releasePromise ??= releaseRuntime(runtime, input, state, () => {
          intakeOpen = false;
          runtime.lifetime.deadline = input.deadlineMonotonicMilliseconds;
          releaseClaim();
        })
          .finally(() => runtime.lifetime.close())
          .catch(() => {
            retainDiagnostic(state, recordDiagnostic("shutdown", "PROVIDER_RELEASE_FAILED"));
            return Object.freeze({
              outcome: "degraded",
              accounting: exportCallbackAccountingSnapshot(state),
              diagnostics: diagnosticsSnapshot(state),
            });
          });
        return releasePromise;
      }),
  });
}

/** Supplies exact-pinned native OTLP HTTP exporters for the selected signals. */
export function makeOtlpExporters(
  config: EnabledOpenTelemetryNodeConfig,
  lifetime = new ExportLifetime()
): Partial<OpenTelemetryNodeExporterSet> {
  const { traces, metrics, logs } = config;
  let spanExporter: SpanExporter | undefined;
  let metricExporter: PushMetricExporter | undefined;
  let logExporter: LogRecordExporter | undefined;
  // Each getter transfers one exporter to the lease independently. The native
  // delegates require metrics helpers, but no meter provider for self-observation.
  return Object.freeze({
    get traces() {
      if (traces === undefined || spanExporter !== undefined) return spanExporter;
      const configuration = makeOtlpHttpConfiguration(traces);
      spanExporter = new OTLPExporterBase<ReadableSpan[]>(
        createOtlpNetworkExportDelegate<ReadableSpan[], IExportTraceServiceResponse>(
          configuration,
          safeResponses(JsonTraceSerializer),
          createOtlpHttpExporterMetrics(
            "otlp_http_span_exporter",
            TraceExporterMetricsHelper,
            configuration.url,
            undefined
          ),
          makeTransport(configuration, lifetime)
        )
      );
      return spanExporter;
    },
    get metrics() {
      if (metrics === undefined || metricExporter !== undefined) return metricExporter;
      const configuration = makeOtlpHttpConfiguration(metrics);
      metricExporter = new OTLPMetricExporterBase(
        createOtlpNetworkExportDelegate<ResourceMetrics, IExportMetricsServiceResponse>(
          configuration,
          safeResponses(JsonMetricsSerializer),
          createOtlpHttpExporterMetrics(
            "otlp_http_metric_exporter",
            MetricsExporterMetricsHelper,
            configuration.url,
            undefined
          ),
          makeTransport(configuration, lifetime)
        ),
        { temporalityPreference: AggregationTemporalityPreference.CUMULATIVE }
      );
      return metricExporter;
    },
    get logs() {
      if (logs === undefined || logExporter !== undefined) return logExporter;
      const configuration = makeOtlpHttpConfiguration(logs);
      logExporter = new OTLPExporterBase<ReadableLogRecord[]>(
        createOtlpNetworkExportDelegate<ReadableLogRecord[], IExportLogsServiceResponse>(
          configuration,
          safeResponses(JsonLogsSerializer),
          createOtlpHttpExporterMetrics(
            "otlp_http_log_exporter",
            LogsExporterMetricsHelper,
            configuration.url,
            undefined
          ),
          makeTransport(configuration, lifetime)
        )
      );
      return logExporter;
    },
  });
}

/** Builds the complete OTLP HTTP transport configuration owned by this provider. */
export function makeOtlpHttpConfiguration(config: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMilliseconds: number;
}): OpenTelemetryNodeOtlpHttpConfiguration {
  const headers = Object.freeze({ ...config.headers, "Content-Type": JSON_CONTENT_TYPE });
  return Object.freeze({
    url: absoluteHttpUrl(config.url),
    // Each HTTP request gets a fresh copy of the configured headers.
    headers: async () => ({ ...headers }),
    timeoutMillis: config.timeoutMilliseconds,
    concurrencyLimit: DEFAULT_OTLP_CONCURRENCY_LIMIT,
    compression: CompressionAlgorithm.NONE,
    agentFactory: httpAgentFactoryFromOptions({ keepAlive: true }),
  });
}

function absoluteHttpUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("OTLP endpoints must use HTTP or HTTPS");
  }
  return url.toString();
}

// Only a bounded warning belongs in the native delegate's diagnostics.
// Its JSON decoders can log input fragments on parse error and the default
// response handler logs the entire partialSuccess object, including free text.
function safeResponses<T>(
  serializer: ISerializer<T, unknown>
): ISerializer<T, { partialSuccess?: { errorMessage: string } }> {
  return {
    serializeRequest: (records) => serializer.serializeRequest(records),
    deserializeResponse: (bytes) => {
      if (!bytes.length) return {};
      try {
        const response: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        );
        if (typeof response === "object" && response !== null && "partialSuccess" in response) {
          const partial = response.partialSuccess;
          if (typeof partial === "object" && partial !== null && Object.keys(partial).length) {
            return { partialSuccess: { errorMessage: "OTLP reported partial success" } };
          }
        }
      } catch {
        diag.warn("Unparseable OTLP export response");
      }
      return {};
    },
  };
}
