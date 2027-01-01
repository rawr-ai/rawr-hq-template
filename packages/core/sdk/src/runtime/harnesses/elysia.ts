import { traceRpcRequest } from "../../../../../../resources/telemetry/providers/opentelemetry-node/rpc-http";
import { TelemetryRuntimeResource } from "../../../../../../resources/telemetry/runtime";
import {
  type BindHttpTracing,
  createElysiaHarness as createServer,
  createWebRpcHarness as createWebServer,
  type ElysiaHarnessConfig,
  type WebRpcHarnessConfig,
} from "../../../../runtime/harnesses/elysia/index";

export type { ElysiaRoutePayload } from "../../../../runtime/process-runtime/src/adapters/elysia";
export type { ServerMountRecord } from "../../app/integrations";
export type { ElysiaHarnessConfig, WebRpcHarnessConfig };

const bindHttpTracing: BindHttpTracing = (access, { instance, trustRemoteParent }) => {
  const telemetry = access.resource(TelemetryRuntimeResource, { instance });
  return (request, dispatch) => traceRpcRequest(telemetry, request, trustRemoteParent, dispatch);
};

/** Serve selected native API and internal RPC handlers on one listener. */
export function createElysiaHarness(config: ElysiaHarnessConfig) {
  return createServer(config, bindHttpTracing);
}

/** Serve a browser build and internal RPC on one listener. Static files stay outside RPC tracing. */
export function createWebRpcHarness(config: WebRpcHarnessConfig) {
  return createWebServer(config, bindHttpTracing);
}
