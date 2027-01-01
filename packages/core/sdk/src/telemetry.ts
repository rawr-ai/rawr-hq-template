// Keep the public type names reachable when consumers emit inferred declarations
// from telemetry alone. The bundled signatures share a private declaration chunk.
/// <reference path="./runtime/resources/index.ts" preserve="true" />
/// <reference path="./runtime/providers/index.ts" preserve="true" />

/**
 * Telemetry declarations, provider-neutral values and the native oRPC Fetch adapter.
 *
 * @remarks
 * This subpath exports no provider acquisition, lease, exporter factory, or
 * instrumentation bootstrap. The Fetch adapter uses the selected process resource.
 */

export type {
  EmitTechnicalLogInput,
  FlushTelemetryInput,
  FlushTelemetryResult,
  TelemetryAttributes,
  TelemetryAvailability,
  TelemetryDiagnostic,
  TelemetryDiagnosticStage,
  TelemetryDiagnostics,
  TelemetryExportCallbackAccounting,
  TelemetryLogSeverity,
  TelemetryProcessIdentity,
  TelemetryResource,
} from "@habitat-ai/resource-telemetry";
export {
  EmitTechnicalLogInputSchema,
  FlushTelemetryInputSchema,
  FlushTelemetryResultSchema,
  TelemetryAttributeKeySchema,
  TelemetryAttributesSchema,
  TelemetryAvailabilitySchema,
  TelemetryDiagnosticSchema,
  TelemetryDiagnosticStageSchema,
  TelemetryDiagnosticsSchema,
  TelemetryExportCallbackAccountingSchema,
  TelemetryIdentityTextSchema,
  TelemetryLogSeveritySchema,
  TelemetryProcessIdentitySchema,
} from "@habitat-ai/resource-telemetry";
export type {
  DisabledOpenTelemetryNodeConfig,
  EnabledOpenTelemetryNodeConfig,
  OpenTelemetryNodeConfig,
} from "@habitat-ai/resource-telemetry/providers/opentelemetry-node";
export {
  DisabledOpenTelemetryNodeConfigSchema,
  EnabledOpenTelemetryNodeConfigSchema,
  OpenTelemetryNodeConfigSchema,
} from "@habitat-ai/resource-telemetry/providers/opentelemetry-node";
export { createRpcFetch } from "../../../../resources/telemetry/providers/opentelemetry-node/rpc-http";
export { defineOpenTelemetryNodeRuntimeProvider } from "../../../../resources/telemetry/providers/opentelemetry-node/runtime";
export { TelemetryRuntimeResource } from "../../../../resources/telemetry/runtime";
