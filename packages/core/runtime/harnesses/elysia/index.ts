import type { OpenAPIV3_1 } from "@orpc/openapi";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type {
  HarnessDescriptor,
  HarnessHealthKind,
  HarnessHealthReport,
  HarnessMountInput,
} from "../src/index";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";
import { createListenerLifetime } from "./lifetime";
import { prepareServerRoutes } from "./public-document";
import { socketPolicy, type WebSocketPolicy, webSocketOwner } from "./websocket";

export type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";

export interface ElysiaHarnessConfig {
  readonly id: string;
  readonly hostname: string;
  readonly port: number;
  /** Receives a fresh copy of the bound listener URL once per successful bind. */
  readonly onListening?: (url: URL) => void | Promise<void>;
  /** Run once before ordinary HTTP dispatch, including discovery and misses. Only true allows it. */
  readonly admitHttp?: (
    request: Request,
    signal: AbortSignal
  ) => true | Response | Promise<true | Response>;
  readonly webSocket?: WebSocketPolicy;
  /** Required for a public API. Select false to serve it without a discovery endpoint. */
  readonly publicDocument?:
    | false
    | {
        readonly path: string;
        readonly info: OpenAPIV3_1.InfoObject;
      };
}

/** Capture cold host configuration; the optional native host loads only during mount. */
export function createElysiaHarness(
  config: ElysiaHarnessConfig
): HarnessDescriptor<MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>> {
  const { id, hostname, port, onListening, admitHttp, publicDocument, webSocket } = config;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof hostname !== "string" ||
    hostname.length === 0 ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    (onListening !== undefined && typeof onListening !== "function") ||
    (admitHttp !== undefined && typeof admitHttp !== "function") ||
    (publicDocument !== undefined &&
      publicDocument !== false &&
      (typeof publicDocument?.path !== "string" ||
        !publicDocument.path.startsWith("/") ||
        /[?#*{}:]/.test(publicDocument.path) ||
        typeof publicDocument.info?.title !== "string" ||
        typeof publicDocument.info?.version !== "string"))
  )
    throw new TypeError("Elysia requires explicit host and publication configuration.");
  const policy = webSocket === undefined ? undefined : socketPolicy(webSocket, hostname);
  const publication = structuredClone(publicDocument);
  return Object.freeze({
    id,
    roles: Object.freeze(["server"] as const),
    surfaces: Object.freeze(["server/api", "server/internal"]),
    async mount(input: HarnessMountInput<MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>>) {
      assertRequiredResourcesReady(input.requiredResources);
      if (!input.roles.includes("server")) throw new TypeError("Elysia requires the server role.");
      const payloads = input.mountReadyPayloads.map((record) => {
        if (
          record.role !== "server" ||
          record.surface !== record.payload.kind ||
          !["server/api", "server/internal"].includes(record.payload.kind) ||
          typeof record.payload.handle !== "function"
        )
          throw new TypeError("Elysia requires selected server mount payloads.");
        return record;
      });
      const { document, upgrades } = await prepareServerRoutes(payloads, publication);
      if ((upgrades.size === 0) !== (policy === undefined))
        throw new TypeError("WebSocket projection and host policy must be selected together.");
      const [{ Elysia }, { isProduction }] = await Promise.all([
        import("elysia"),
        import("elysia/error"),
      ]);
      const app = new Elysia();
      if (document !== undefined && publication)
        app.get(
          publication.path,
          () =>
            new Response(document, {
              headers: { "content-type": "application/json" },
            })
        );
      app.all(
        "*",
        async ({ request }) => {
          for (const { payload } of payloads) {
            const result = await payload.handle(request);
            if (result.matched) return result.response;
          }
          return new Response("Not found", { status: 404 });
        },
        { parse: "none" }
      );
      const lifetime = createListenerLifetime();
      const dispatch = app.compile().fetch;
      const http =
        admitHttp === undefined
          ? dispatch
          : (request: Request) =>
              lifetime.admit(
                request,
                (signal) => admitHttp(request, signal),
                (allowed) =>
                  allowed === true ? dispatch(request) : new Response(null, { status: 500 })
              );
      const sockets =
        policy === undefined ? undefined : webSocketOwner(upgrades, policy, http, lifetime);
      const nativeStop = createOwnerStop(() =>
        (sockets ?? lifetime).stop(() => server.stop(false))
      );
      const health = async (kind: HarnessHealthKind): Promise<HarnessHealthReport> => ({
        launchIdentity: input.launchIdentity,
        harnessId: id,
        kind,
        status: lifetime.signal.aborted ? "failing" : "passing",
        findings: [],
      });
      const mounted = Object.freeze({
        stop() {
          lifetime.end();
          return nativeStop();
        },
        readiness: () => health("readiness"),
        liveness: () => health("liveness"),
      });

      // Retain ownership until the observer settles.
      const server = Bun.serve({
        hostname,
        port,
        ...(sockets === undefined
          ? { fetch: http }
          : { websocket: sockets.websocket, fetch: sockets.fetch }),
        reusePort: false,
        id: null,
        idleTimeout: 30,
        development: !isProduction,
      });
      if (onListening !== undefined) {
        try {
          await onListening(new URL(server.url));
        } catch (error) {
          // A cleanup failure must not replace the observer's original error.
          await mounted.stop().catch(() => undefined);
          throw error;
        }
      }
      return mounted;
    },
  });
}
