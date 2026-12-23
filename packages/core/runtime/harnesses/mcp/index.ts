import { type Context, Effect, Layer, type Stdio } from "effect";
import { McpServer } from "effect/ai";
import { HttpEffect, HttpRouter } from "effect/http";
import { McpHttpBinding } from "../../definition/src/server-mcp-caller";
import type { McpMountPayload } from "../../process-runtime/src/mcp-payload";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type {
  HarnessDescriptor,
  HarnessHealthKind,
  HarnessHealthReport,
  HarnessMountInput,
} from "../src/harness-descriptor";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";

type StdioTransport = {
  readonly kind: "stdio";
  readonly stdio: Layer.Layer<Stdio.Stdio>;
  readonly onStdinEnd?: "interrupt" | "drain";
  /** Notify the owning entrypoint after native settlement so it can stop its process. */
  readonly onClose: () => void;
};

type Admission = true | Response | McpHttpBinding;

type HttpTransport = {
  readonly kind: "http";
  readonly hostname: string;
  readonly port: number;
  readonly path: `/${string}`;
  /** Check each request, including discovery and sessions. Pass the signal to pending I/O. */
  readonly admit: (request: Request, signal: AbortSignal) => Admission | Promise<Admission>;
  /** Native Bun body limit in bytes. Omit to keep the listener default. */
  readonly maxRequestBodySize?: number;
  /** Exact Host values accepted behind an ingress. Defaults to the listener's authority. */
  readonly allowedHosts?: readonly string[];
  readonly allowedOrigins?: readonly string[];
  readonly allowSessionTermination?: boolean;
  readonly maxSessions?: number;
  readonly onListening?: (endpoint: URL) => void;
};

type ServerOptions = Parameters<typeof McpServer.run>[0];
export type McpHarnessConfig = ServerOptions & {
  readonly id: string;
  readonly transport: HttpTransport | StdioTransport;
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
    transport.kind !== "http" ||
    typeof transport.hostname !== "string" ||
    !transport.hostname.trim() ||
    !Number.isInteger(transport.port) ||
    transport.port < 0 ||
    transport.port > 65535 ||
    typeof transport.path !== "string" ||
    !/^\/(?:[a-zA-Z0-9._~-]+(?:\/[a-zA-Z0-9._~-]+)*)?$/.test(transport.path) ||
    transport.path.split("/").some((segment) => segment === "." || segment === "..") ||
    typeof transport.admit !== "function" ||
    (transport.maxRequestBodySize !== undefined &&
      (!Number.isSafeInteger(transport.maxRequestBodySize) || transport.maxRequestBodySize < 1)) ||
    (transport.onListening !== undefined && typeof transport.onListening !== "function")
  )
    throw new TypeError("MCP HTTP requires a native listener, exact path and admission policy.");
  const { allowedHosts, allowedOrigins } = transport;
  for (const values of [allowedHosts, allowedOrigins]) {
    if (
      values !== undefined &&
      (!Array.isArray(values) ||
        values.some((entry) => typeof entry !== "string" || !entry.trim() || entry === "*"))
    )
      throw new TypeError("MCP HTTP requires exact authorities and origins.");
  }
  return Object.freeze({
    ...transport,
    allowedHosts: allowedHosts === undefined ? undefined : Object.freeze([...allowedHosts]),
    allowedOrigins: allowedOrigins === undefined ? undefined : Object.freeze([...allowedOrigins]),
  });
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
      if (new URL(request.url).pathname !== transport.path)
        return new Response(null, { status: 404 });
      const authority = request.headers.get("host");
      if (!authority || !(transport.allowedHosts ?? [server.url.host]).includes(authority))
        return new Response(null, { status: 403 });
      const origin = request.headers.get("origin");
      if (origin !== null && !transport.allowedOrigins?.includes(origin))
        return new Response(null, { status: 403 });
      const verification = AbortSignal.any([request.signal, signal]);
      const allowed = await transport.admit(request, verification);
      if (verification.aborted) return new Response(null, { status: 503 });
      if (allowed instanceof Response) return allowed;
      if (allowed !== true && !(allowed instanceof McpHttpBinding))
        return new Response(null, { status: 403 });
      // An admitted tool call can outlive Bun's idle timeout. The client retains cancellation.
      server.timeout(request, 0);
      return handle(request, McpHttpBinding.context(allowed));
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
                const listener = yield* Effect.acquireRelease(
                  Effect.sync(() => listen(transport, handle, signal)),
                  (owner) => Effect.promise(() => owner.stop(false))
                );
                transport.onListening?.(new URL(transport.path, listener.url));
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
