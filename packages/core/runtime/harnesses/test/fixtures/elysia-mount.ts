import type {
  ElysiaRoutePayload,
  MountReadySurfaceRuntimeRecord,
} from "../../../process-runtime/src/index";
import type { HarnessMountInput } from "../../src/index";

export function input(
  payload: ElysiaRoutePayload
): HarnessMountInput<MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>> {
  return {
    launchIdentity: {
      app: "app",
      process: "server",
      entrypoint: "main",
      deployment: "test",
      source: "test",
    },
    roles: ["server"],
    mountReadyPayloads: [
      {
        kind: "runtime.mount-ready-surface",
        surfacePlanId: "surface",
        pluginOwnerId: "plugin",
        role: "server",
        surface: payload.kind,
        capability: "test",
        harnessId: "http",
        serviceBindings: [],
        payload,
        payloadSchemas: [],
        findings: [],
        observations: [],
      },
    ],
    processAccess: {
      appId: "app",
      processId: "server",
      entrypointId: "main",
      profileId: "test",
      roles: ["server"],
      resource: () => {
        throw Error("Host cannot acquire resources");
      },
      optionalResource: () => undefined,
    },
    requiredResources: { ready: true, resources: [] },
    reports: { report() {} },
  };
}

export function config(port: number) {
  return {
    id: "http",
    hostname: "127.0.0.1",
    port,
    publicDocument: { path: "/openapi.json", info: { title: "Test", version: "1" } },
  };
}

export async function freePort(): Promise<number> {
  const reservation = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    id: null,
    fetch: () => new Response(),
  });
  const port = reservation.port!;
  await reservation.stop(true);
  return port;
}
