import type { OpenAPIV3_1 } from "@orpc/openapi";
import {
  type ElysiaRoutePayload,
  handleInListenerScope,
} from "../../process-runtime/src/adapters/elysia";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type {
  HarnessDescriptor,
  HarnessHealthKind,
  HarnessHealthReport,
  HarnessMountInput,
  ProcessRuntimeAccess,
  RuntimeLaunchIdentity,
} from "../src/index";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";
import { createListenerLifetime } from "./lifetime";
import { prepareServerRoutes } from "./public-document";
import { captureWeb, type PreparedWeb, type WebRecord, type WebSelection } from "./web-rpc";
import { socketPolicy, type WebSocketPolicy, webSocketOwner } from "./websocket";

export type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";

type TraceHttp = (request: Request, dispatch: () => Promise<Response>) => Promise<Response>;
export type BindHttpTracing = (
  access: ProcessRuntimeAccess,
  selection: NonNullable<ListenerConfig["httpTracing"]>
) => TraceHttp;

interface ListenerConfig {
  readonly id: string;
  readonly hostname: string;
  readonly port: number;
  /** Receives a fresh copy of the bound listener URL once per successful bind. */
  readonly onListening?: (url: URL) => void | Promise<void>;
  /** Select one parent policy for RPC dispatch on this listener, after HTTP admission. */
  readonly httpTracing?: {
    /** Accept a caller's trace parent only on a listener with trusted ingress. */
    readonly trustRemoteParent: boolean;
    /** The process telemetry resource instance, if named. */
    readonly instance?: string;
  };
  /** Run once before ordinary HTTP dispatch, including discovery and misses. Only true allows it. */
  readonly admitHttp?: (
    request: Request,
    signal: AbortSignal
  ) => true | Response | Promise<true | Response>;
}

export interface ElysiaHarnessConfig extends ListenerConfig {
  readonly webSocket?: WebSocketPolicy;
  /** Required for a public API. Select false to serve it without a discovery endpoint. */
  readonly publicDocument?:
    | false
    | {
        readonly path: string;
        readonly info: OpenAPIV3_1.InfoObject;
      };
}

type ServerRecord = MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>;

export interface WebRpcHarnessConfig extends ListenerConfig {
  /** Reserved even when this process selects only the web surface. */
  readonly rpcBase: `/${string}`;
  readonly web: WebSelection;
  readonly webSocket?: never;
  readonly publicDocument?: never;
}

type WebDriver = HarnessDescriptor<ServerRecord | WebRecord>;
type BoundWebRoot = (url: URL, document: Response) => Promise<void>;
type WebLaunch = {
  readonly driver: WebDriver;
  readonly endpoint: { readonly port: number; readonly rpcBase: string };
};
const webLaunches = new WeakMap<object, (observe: BoundWebRoot) => WebLaunch>();

/** Give one installed launch its own observer. Preserve the author's observer and shared listener. */
export function observeWebRoot(driver: object, observe: BoundWebRoot): WebLaunch {
  const bind = webLaunches.get(driver);
  if (!bind) throw new TypeError("Use createWebRpcHarness on 127.0.0.1 for the Mac menu.");
  return bind(observe);
}

/** Serve the selected browser build and optional internal procedures on one listener. */
export function createWebRpcHarness(
  config: WebRpcHarnessConfig,
  bindTracing?: BindHttpTracing
): HarnessDescriptor<ServerRecord | WebRecord> {
  const listener = listenerConfig(config, bindTracing);
  if (config.webSocket !== undefined || config.publicDocument !== undefined)
    throw new TypeError("Web RPC does not support public APIs or WebSockets.");
  const { rpcBase } = config;
  const web = captureWeb(config.web, rpcBase);
  const bind = (observe?: BoundWebRoot): WebDriver =>
    Object.freeze({
      id: listener.id,
      roles: Object.freeze(["web", "server"] as const),
      surfaces: Object.freeze(["web/app", "server/internal"]),
      async mount(input: HarnessMountInput<ServerRecord | WebRecord>) {
        assertRequiredResourcesReady(input.requiredResources);
        return listen(listener, input.launchIdentity, web.select(input), {
          prepareWeb: web.prepare,
          observe,
          traceHttp: listener.trace?.(input.processAccess),
        });
      },
    });
  const driver = bind();
  if (listener.hostname === "127.0.0.1")
    webLaunches.set(driver, (observe) => ({
      driver: bind(observe),
      endpoint: { port: listener.port, rpcBase },
    }));
  return driver;
}

function listenerConfig(
  { id, hostname, port, onListening, admitHttp, httpTracing }: ListenerConfig,
  bindTracing?: BindHttpTracing
) {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof hostname !== "string" ||
    hostname.length === 0 ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    (onListening !== undefined && typeof onListening !== "function") ||
    (admitHttp !== undefined && typeof admitHttp !== "function")
  )
    throw new TypeError("Elysia requires explicit host and publication configuration.");
  const listener = { id, hostname, port, onListening, admitHttp };
  if (httpTracing === undefined) return { ...listener, trace: undefined };
  const { trustRemoteParent, instance } = httpTracing ?? {};
  if (!bindTracing || typeof trustRemoteParent !== "boolean")
    throw new TypeError("HTTP tracing requires an explicit remote parent policy.");
  if (instance !== undefined && typeof instance !== "string")
    throw new TypeError("HTTP tracing requires a valid telemetry instance.");
  return {
    ...listener,
    trace: (access: ProcessRuntimeAccess) => bindTracing(access, { trustRemoteParent, instance }),
  };
}

/** Capture cold host configuration; the optional native host loads only during mount. */
export function createElysiaHarness(
  config: ElysiaHarnessConfig,
  bindTracing?: BindHttpTracing
): HarnessDescriptor<MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>> {
  const listener = listenerConfig(config, bindTracing);
  const { id, hostname } = listener;
  const { publicDocument, webSocket } = config;
  if (
    publicDocument !== undefined &&
    publicDocument !== false &&
    (typeof publicDocument?.path !== "string" ||
      !publicDocument.path.startsWith("/") ||
      /[?#*{}:]/.test(publicDocument.path) ||
      typeof publicDocument.info?.title !== "string" ||
      typeof publicDocument.info?.version !== "string")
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
      return listen(listener, input.launchIdentity, payloads, {
        publication,
        policy,
        traceHttp: listener.trace?.(input.processAccess),
      });
    },
  });
}

async function listen(
  { id, hostname, port, onListening, admitHttp }: ListenerConfig,
  launchIdentity: RuntimeLaunchIdentity,
  payloads: readonly ServerRecord[],
  {
    publication,
    policy,
    prepareWeb,
    observe,
    traceHttp,
  }: {
    publication?: ElysiaHarnessConfig["publicDocument"];
    policy?: ReturnType<typeof socketPolicy>;
    prepareWeb?: () => Promise<PreparedWeb>;
    observe?: BoundWebRoot;
    traceHttp?: TraceHttp;
  }
) {
  const { document, upgrades } = await prepareServerRoutes(payloads, publication);
  if ((upgrades.size === 0) !== (policy === undefined))
    throw new TypeError("WebSocket projection and host policy must be selected together.");
  const web = await prepareWeb?.();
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
  async function dispatchRpc(request: Request) {
    for (const { payload } of payloads) {
      const result = await (traceHttp
        ? handleInListenerScope(payload, request)
        : payload.handle(request));
      if (result.matched) return result.response;
    }
    return notFound();
  }
  app.all(
    "*",
    async ({ request }) => {
      if (web) {
        const pathname = new URL(request.url).pathname;
        if (!web.ownsRpc(pathname)) return (await web.serve(request, pathname)) ?? notFound();
      }
      return traceHttp ? traceHttp(request, () => dispatchRpc(request)) : dispatchRpc(request);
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
  const nativeStop = createOwnerStop(() => (sockets ?? lifetime).stop(() => server.stop(false)));
  const health = async (kind: HarnessHealthKind): Promise<HarnessHealthReport> => ({
    launchIdentity,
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
  if (onListening || observe) {
    try {
      await onListening?.(new URL(server.url));
      if (observe) {
        const url = new URL(server.url);
        const document = await web?.serve(new Request(url.href), "/");
        if (!document) throw new TypeError("The bound web listener needs a root document.");
        await observe(url, document);
      }
    } catch (error) {
      // A cleanup failure must not replace the observer's original error.
      await mounted.stop().catch(() => undefined);
      throw error;
    }
  }
  return mounted;
}

function notFound() {
  return new Response("Not found", { status: 404 });
}
