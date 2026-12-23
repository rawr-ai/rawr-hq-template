import type { Attributes, SpanContext } from "@opentelemetry/api";
import { isSpanContextValid, SpanStatusCode } from "@opentelemetry/api";
import type { InstrumentationScope } from "@opentelemetry/core";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { ResourceMetrics } from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import {
  ATTR_ERROR_TYPE,
  ATTR_EXCEPTION_TYPE,
  ERROR_TYPE_VALUE_OTHER,
} from "@opentelemetry/semantic-conventions";
import type { EnabledOpenTelemetryNodeConfig } from "./index.js";
import { selectFlatAttributes } from "./records.js";

// The OTLP delegate can log a batch before serializing it. Build new native
// records from admitted data and never hand an ended SDK span to that delegate.
export function makeExportPolicy(config: EnabledOpenTelemetryNodeConfig) {
  const tracesSelected = config.traces !== undefined;
  const paths = [...config.exportedAttributePaths];
  const names = new Set([
    "runtime.execution",
    "service.operation",
    "call_procedure",
    "handler",
    "middleware",
    "exception",
    "habitat.runtime",
    "@orpc/opentelemetry",
    "@habitat-ai/sdk/telemetry",
    ...(config.exportedNames ?? []),
  ]);
  const defaults = selectFlatAttributes(paths, config.defaultAttributes);
  const literals = new Map(
    paths.map((key) => [key, new Set(config.exportedAttributeValues?.[key] ?? [])])
  );
  const scopes = new Map<string, InstrumentationScope>();

  function scope(input: InstrumentationScope): InstrumentationScope {
    const name = names.has(input.name) ? input.name : "unknown";
    let value = scopes.get(name);
    if (!value) {
      value = { name };
      scopes.set(name, value);
    }
    return value;
  }

  function attributes(input: Readonly<Record<string, unknown>>): Attributes {
    const safe: Attributes = {};
    for (const [key, value] of Object.entries(selectFlatAttributes(paths, input))) {
      if (key === ATTR_ERROR_TYPE || key === "exception" || key.startsWith("exception.")) continue;
      if (typeof value === "string" && value !== defaults[key] && !literals.get(key)?.has(value))
        continue;
      safe[key] = value;
    }
    return safe;
  }

  function span(value: ReadableSpan): ReadableSpan {
    const own = context(value.spanContext());
    const parent = value.parentSpanContext;
    const failed = value.status.code === SpanStatusCode.ERROR;
    const fields = attributes(value.attributes);
    if (failed) fields[ATTR_ERROR_TYPE] = ERROR_TYPE_VALUE_OTHER;
    return {
      name: names.has(value.name) ? value.name : "operation",
      kind: value.kind,
      spanContext: () => own,
      ...(parent && isSpanContextValid(parent) ? { parentSpanContext: context(parent) } : {}),
      startTime: value.startTime,
      endTime: value.endTime,
      status: { code: value.status.code },
      attributes: fields,
      links: value.links
        .filter((link) => isSpanContextValid(link.context))
        .map((link) => ({
          context: context(link.context),
          attributes: attributes(link.attributes ?? {}),
        })),
      events: value.events.map((event) => ({
        name: names.has(event.name) ? event.name : "event",
        time: event.time,
        attributes:
          event.name === "exception"
            ? { [ATTR_EXCEPTION_TYPE]: "unknown" }
            : attributes(event.attributes ?? {}),
      })),
      duration: value.duration,
      ended: value.ended,
      resource: value.resource,
      instrumentationScope: scope(value.instrumentationScope),
      droppedAttributesCount: value.droppedAttributesCount,
      droppedEventsCount: value.droppedEventsCount,
      droppedLinksCount: value.droppedLinksCount,
    };
  }

  function log(value: ReadableLogRecord): ReadableLogRecord {
    const parent = tracesSelected ? value.spanContext : undefined;
    const fields = attributes(value.attributes);
    if (value.attributes["record.kind"] === "technical-log")
      fields["record.kind"] = "technical-log";
    const severity = value.severityNumber;
    if (severity !== undefined && severity >= 17) fields[ATTR_ERROR_TYPE] = ERROR_TYPE_VALUE_OTHER;
    return {
      hrTime: value.hrTime,
      hrTimeObserved: value.hrTimeObserved,
      ...(parent && isSpanContextValid(parent) ? { spanContext: context(parent) } : {}),
      ...(severity !== undefined ? { severityNumber: severity } : {}),
      ...(value.eventName && names.has(value.eventName) ? { eventName: value.eventName } : {}),
      resource: value.resource,
      instrumentationScope: scope(value.instrumentationScope),
      attributes: fields,
      droppedAttributesCount: value.droppedAttributesCount,
    };
  }

  // Dimensions are selected by the native view before aggregation. Filtering
  // them here would collapse distinct time series into duplicate data points.
  function metrics(value: ResourceMetrics): ResourceMetrics {
    return {
      resource: value.resource,
      scopeMetrics: value.scopeMetrics
        .filter((group) => names.has(group.scope.name))
        .map((group) => ({
          scope: scope(group.scope),
          metrics: group.metrics
            .filter((metric) => names.has(metric.descriptor.name))
            .map((metric) => ({
              ...metric,
              descriptor: {
                name: metric.descriptor.name,
                valueType: metric.descriptor.valueType,
                description: "",
                unit: names.has(metric.descriptor.unit) ? metric.descriptor.unit : "",
              },
            })),
        })),
    };
  }
  return { span, log, metrics, attributes };
}

export type ExportPolicy = ReturnType<typeof makeExportPolicy>;

function context({ traceId, spanId, traceFlags, isRemote }: SpanContext): SpanContext {
  return { traceId, spanId, traceFlags, ...(isRemote === undefined ? {} : { isRemote }) };
}
