import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import type { LogRecordExporter, ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { PushMetricExporter, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";

import type { ExportPolicy } from "./export-policy.js";
import {
  accountExportCallbackItems,
  recordDiagnostic,
  retainDiagnostic,
  type TelemetryRecordState,
} from "./neutral.js";

export function accountingSpanExporter(
  exporter: SpanExporter,
  state: TelemetryRecordState,
  policy: ExportPolicy
): SpanExporter {
  return {
    export: (spans: ReadableSpan[], callback: (result: ExportResult) => void): void => {
      containExport(state, "traces", "TRACE_EXPORT_FAILED", spans.length, callback, (complete) =>
        exporter.export(spans.map(policy.span), complete)
      );
    },
    shutdown: () => exporter.shutdown(),
    ...(exporter.forceFlush === undefined
      ? {}
      : { forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve() }),
  };
}

export function accountingLogExporter(
  exporter: LogRecordExporter,
  state: TelemetryRecordState,
  policy: ExportPolicy
): LogRecordExporter {
  return {
    export: (records: ReadableLogRecord[], callback: (result: ExportResult) => void): void => {
      containExport(state, "logs", "LOG_EXPORT_FAILED", records.length, callback, (complete) =>
        exporter.export(records.map(policy.log), complete)
      );
    },
    forceFlush: async () => {
      try {
        await exporter.forceFlush();
      } catch {
        // Native log batching can contain the rejection internally. Retain its neutral diagnostic
        // while allowing pending callbacks and shutdown to settle.
        retainDiagnostic(state, recordDiagnostic("flush", "LOG_FLUSH_FAILED"));
      }
    },
    shutdown: () => exporter.shutdown(),
  };
}

export function accountingMetricExporter(
  exporter: PushMetricExporter,
  state: TelemetryRecordState,
  policy: ExportPolicy
): PushMetricExporter {
  const selectAggregationTemporality = exporter.selectAggregationTemporality?.bind(exporter);
  const selectAggregation = exporter.selectAggregation?.bind(exporter);
  return {
    export: (metrics: ResourceMetrics, callback: (result: ExportResult) => void): void => {
      const selected = policy.metrics(metrics);
      const points = countMetricPoints(selected);
      if (points === 0) {
        callback({ code: ExportResultCode.SUCCESS });
        return;
      }
      containExport(state, "metrics", "METRIC_EXPORT_FAILED", points, callback, (complete) =>
        exporter.export(selected, complete)
      );
    },
    forceFlush: () => exporter.forceFlush(),
    shutdown: () => exporter.shutdown(),
    ...(selectAggregationTemporality === undefined ? {} : { selectAggregationTemporality }),
    ...(selectAggregation === undefined ? {} : { selectAggregation }),
  };
}

function containExport(
  state: TelemetryRecordState,
  signal: "traces" | "metrics" | "logs",
  diagnosticCode: string,
  count: number,
  callback: (result: ExportResult) => void,
  start: (complete: (result: ExportResult) => void) => void
): void {
  let completed = false;
  const complete = (result: ExportResult): void => {
    if (completed) return;
    completed = true;
    if (result.code === ExportResultCode.SUCCESS) {
      accountExportCallbackItems(state, signal, "successItems", count);
    } else {
      accountExportCallbackItems(state, signal, "failureItems", count);
      retainDiagnostic(state, recordDiagnostic("export", diagnosticCode));
    }
    // The batch processors can forward the transport error (and a server
    // response body) to the global diagnostic logger. Keep only its outcome.
    callback({ code: result.code });
  };
  try {
    start(complete);
  } catch {
    complete({ code: ExportResultCode.FAILED });
  }
}

function countMetricPoints(metrics: ResourceMetrics): number {
  return metrics.scopeMetrics.reduce(
    (scopeTotal, scope) =>
      scopeTotal +
      scope.metrics.reduce((metricTotal, metric) => metricTotal + metric.dataPoints.length, 0),
    0
  );
}
