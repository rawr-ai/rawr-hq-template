import { type Context, Effect, Layer, type Stdio } from "effect";
import { McpServer } from "effect/ai";
import { HttpEffect, HttpRouter } from "effect/http";
import type { McpMountPayload } from "../../process-runtime/src/mcp-payload";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type {
  HarnessDescriptor,
  HarnessHealthKind,
  HarnessHealthReport,
  HarnessMountInput,
} from "../src/harness-descriptor";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";
import {
  type Admit,
  admitHttp,
  attachHttp,
  checkEndpoint,
  discardAdmission,
  type HttpEndpoint,
  type HttpHandlerTransport,
} from "./http-handler";

type StdioTransport = {
  readonly kind: "stdio";
  readonly stdio: Layer.Layer<Stdio.Stdio>;
  readonly onStdinEnd?: "interrupt" | "drain";
  /** Notify the owning entrypoint after native settlement so it can stop its process. */
  readonly onClose: () => void;
};

type HttpTransport = HttpEndpoint & {
  readonly kind: "http";
  readonly hostname: string;
  readonly port: number;
  /** Check each request, including discovery and sessions. Pass the signal to pending I/O. */
  readonly admit: Admit;
  /** Native Bun body limit in bytes. Omit to keep the listener default. */
  readonly maxRequestBodySize?: number;
  /** Exact Host values accepted behind an ingress. Defaults to the listener's authority. */
  readonly allowedHosts?: readonly string[];
  readonly onListening?: (endpoint: URL) => void;
};

type ServerOptions = Parameters<typeof McpServer.run>[0];
export type McpHarnessConfig = ServerOptions & {
  readonly id: string;
  readonly transport: HttpTransport | HttpHandlerTransport | StdioTransport;
};

type Record = MountReadySurfaceRuntimeRecord<McpMountPayload>;

function selectTransport(transport: McpHarnessConfig["transport"]) {
  if (transport.kind === "stdio") {
    if (
      !Layer.isLayer(transport.stdio) ||
      typeof transport.onClose !== "function" ||
      (transport.onStdinEnd !== undefined && !["interrupt", "drain"].includes(transport.onStdinEnd))
    )
      throw new TypeError("MCP stdio requires a native Stdio layer and a close notification.");
    return Object.freeze({ ...transport });
  }
  if (
    typeof transport.path !== "string" ||
    !/^\/(?:[a-zA-Z0-9._~-]+(?:\/[a-zA-Z0-9._~-]+)*)?$/.test(transport.path) ||
    transport.path.split("/").some((segment) => segment === "." || segment === "..")
  )
    throw new TypeError("MCP HTTP requires an exact path.");
  const allowedOrigins = exactValues(transport.allowedOrigins);
  if (transport.kind === "http-handler") {
    if (typeof transport.attach !== "function")
      throw new TypeError("MCP HTTP requires a route attachment.");
    return Object.freeze({ ...transport, allowedOrigins });
  }
  if (
    transport.kind !== "http" ||
    typeof transport.hostname !== "string" ||
    !transport.hostname.trim() ||
    !Number.isInteger(transport.port) ||
    transport.port < 0 ||
    transport.port > 65535 ||
    typeof transport.admit !== "function" ||
    (transport.maxRequestBodySize !== undefined &&
      (!Number.isSafeInteger(transport.maxRequestBodySize) || transport.maxRequestBodySize < 1)) ||
    (transport.onListening !== undefined && typeof transport.onListening !== "function")
  )
    throw new TypeError("MCP HTTP requires a native listener, exact path and admission policy.");
  return Object.freeze({
    ...transport,
    allowedHosts: exactValues(transport.allowedHosts),
    allowedOrigins,
  });
}

function exactValues(values: readonly string[] | undefined) {
  if (values === undefined) return undefined;
  if (
    !Array.isArray(values) ||
    values.some((entry) => typeof entry !== "string" || !entry.trim() || entry === "*")
  )
    throw new TypeError("MCP HTTP requires exact authorities and origins.");
  return Object.freeze([...values]);
}

function listen(
  transport: HttpTransport,
  handle: (request: Request, context: Context.Context<never>) => Promise<Response>,
  signal: AbortSignal
) {
  return Bun.serve({
    hostname: transport.hostname,
    port: transport.port,
    development: false,
    maxRequestBodySize: transport.maxRequestBodySize,
    async fetch(request, server) {
      if (signal.aborted) return new Response(null, { status: 503 });
      const refusal = checkEndpoint(request, transport);
      if (refusal) return refusal;
      const authority = request.headers.get("host");
      if (!authority || !(transport.allowedHosts ?? [server.url.host]).includes(authority))
        return new Response(null, { status: 403 });
      const verification = AbortSignal.any([request.signal, signal]);
      const caller = await admitHttp(request, verification, transport.admit);
      if (verification.aborted) return discardAdmission(caller, verification.reason);
      if (caller instanceof Response) return caller;
      // An admitted tool call can outlive Bun's idle timeout. The client retains cancellation.
      server.timeout(request, 0);
      return handle(request, caller);
    },
    error: () => new Response(null, { status: 500 }),
  });
}

/** Mount one selected catalogue. Effect owns the MCP registry, protocol and request scopes. */
export function createMcpHarness(config: McpHarnessConfig): HarnessDescriptor<Record> {
  const { id, transport: selected, ...options } = config;
  if (
    ![id, options.name, options.version].every(
      (value) => typeof value === "string" && value.trim()
    ) ||
    !Array.isArray(options.protocols) ||
    options.protocols.length === 0
  )
    throw new TypeError("MCP requires a harness ID, server name, version and native protocols.");
  const transport = selectTransport(selected);
  const protocols: ServerOptions["protocols"] = [
    options.protocols[0],
    ...options.protocols.slice(1),
  ];
  return Object.freeze({
    id,
    roles: Object.freeze(["server"] as const),
    surfaces: Object.freeze(["server/mcp"]),
    async mount(input: HarnessMountInput<Record>) {
      assertRequiredResourcesReady(input.requiredResources);
      const [record] = input.mountReadyPayloads;
      if (
        !input.roles.includes("server") ||
        input.mountReadyPayloads.length !== 1 ||
        !record ||
        record.role !== "server" ||
        record.harnessId !== id ||
        record.surface !== "server/mcp" ||
        record.payload.kind !== "server/mcp" ||
        typeof record.payload.serve !== "function"
      )
        throw new TypeError("MCP requires exactly one selected server/mcp catalogue.");

      const controller = new AbortController();
      const { signal } = controller;
      const ready = Promise.withResolvers<void>();
      let mounted = false;
      let settled = false;
      const serving = record.payload.serve(
        (registrations) =>
          Effect.scoped(
            Effect.gen(function* () {
              const server = { ...options, protocols, registrations };
              if (transport.kind === "stdio") {
                yield* Layer.build(
                  McpServer.layerStdio({
                    ...server,
                    onStdinEnd: transport.onStdinEnd ?? "interrupt",
                  }).pipe(Layer.provide(transport.stdio))
                );
              } else {
                const router = yield* HttpRouter.toHttpEffect(
                  McpServer.layerHttp({
                    ...server,
                    path: transport.path,
                    allowedOrigins: transport.allowedOrigins,
                    allowSubscriptions: false,
                    allowSessionTermination: transport.allowSessionTermination,
                    maxSessions: transport.maxSessions,
                  })
                );
                const handle = HttpEffect.toWebHandler(Effect.interruptible(router));
                if (transport.kind === "http-handler") {
                  yield* Effect.acquireRelease(
                    Effect.sync(() => attachHttp(transport, handle, controller)),
                    (detach) => Effect.promise(detach)
                  );
                } else {
                  const listener = yield* Effect.acquireRelease(
                    Effect.sync(() => listen(transport, handle, signal)),
                    (owner) => Effect.promise(() => owner.stop(false))
                  );
                  transport.onListening?.(new URL(transport.path, listener.url));
                }
              }
              mounted = true;
              ready.resolve();
              return yield* Effect.never;
            })
          ),
        signal
      );
      const lifetime = serving.finally(() => {
        settled = true;
        if (mounted && transport.kind === "stdio" && !signal.aborted) transport.onClose();
      });
      void lifetime.then(() => {
        if (!mounted) ready.reject(new Error("MCP closed before it was ready."));
      }, ready.reject);
      await ready.promise;
      const stop = createOwnerStop(() => {
        controller.abort();
        return lifetime;
      });
      const health = async (kind: HarnessHealthKind): Promise<HarnessHealthReport> => ({
        launchIdentity: input.launchIdentity,
        harnessId: id,
        kind,
        status: signal.aborted || settled ? "failing" : "passing",
        findings: [],
      });
      return Object.freeze({
        stop,
        readiness: () => health("readiness"),
        liveness: () => health("liveness"),
      });
    },
  });
}
