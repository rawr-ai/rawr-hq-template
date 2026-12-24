import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import type {
  WebSocketCalls,
  WebSocketProjection,
} from "../../process-runtime/src/adapters/websocket";

/** Exact public origin and per-peer limits for browser-initiated unary calls. */
export interface WebSocketPolicy {
  readonly origin: string;
  /** Concurrent procedures including unfinished descendants. Defaults to 16. */
  readonly maxInFlight?: number;
  /** Maximum bytes in either direction per message. Defaults to 1 MiB. */
  readonly maxPayloadLength?: number;
  /** Native Bun backpressure threshold in bytes. Defaults to 1 MiB. */
  readonly backpressureLimit?: number;
}

export function socketPolicy(input: WebSocketPolicy) {
  const origin = new URL(input.origin);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.origin !== input.origin ||
    origin.host.includes("*")
  )
    throw new TypeError("WebSocket intake requires an exact public HTTP origin.");
  const {
    maxInFlight = 16,
    maxPayloadLength = 1024 * 1024,
    backpressureLimit = 1024 * 1024,
  } = input;
  for (const limit of [maxInFlight, maxPayloadLength, backpressureLimit]) {
    if (!Number.isInteger(limit) || limit <= 0 || limit > 0x7fffffff)
      throw new TypeError("WebSocket limits must be positive 32-bit integers.");
  }
  return {
    origin: origin.origin,
    host: origin.host,
    maxInFlight,
    maxPayloadLength,
    backpressureLimit,
  };
}

type Connect = Exclude<Awaited<ReturnType<WebSocketProjection["admit"]>>, Response>;
type Socket = ServerWebSocket<Connect>;

export function webSocketOwner(
  routes: ReadonlyMap<string, WebSocketProjection>,
  policy: ReturnType<typeof socketPolicy>,
  http: (request: Request) => Response | Promise<Response>
) {
  const ending = new AbortController();
  const peers = new Map<Socket, WebSocketCalls>();
  const tasks = new Set<Promise<unknown>>();
  let closeFailure: { error: unknown } | undefined;

  function retain<T>(task: Promise<T>) {
    tasks.add(task);
    const settled = () => tasks.delete(task);
    void task.then(settled, settled);
    return task;
  }

  async function closePeer(peer: WebSocketCalls) {
    try {
      await peer.close();
    } catch (error) {
      closeFailure ??= { error };
    }
  }

  function disconnect(socket: Socket, code?: number) {
    const peer = peers.get(socket);
    if (!peer) return;
    peers.delete(socket);
    retain(closePeer(peer));
    if (code !== undefined) socket.close(code);
  }

  const websocket: WebSocketHandler<Connect> = {
    maxPayloadLength: policy.maxPayloadLength,
    backpressureLimit: policy.backpressureLimit,
    closeOnBackpressureLimit: true,
    open(socket) {
      if (ending.signal.aborted) return socket.close(1001);
      const peer = socket.data({
        send(data) {
          if (!peers.has(socket)) return;
          if (Buffer.byteLength(data) > policy.maxPayloadLength) return disconnect(socket, 1009);
          // Bun has already queued -1. Replaying on drain would duplicate the reply.
          if (socket.send(data) === 0) disconnect(socket, 1011);
        },
      });
      peers.set(socket, peer);
    },
    message(socket, data) {
      const peer = peers.get(socket);
      if (!peer) return;
      // Dispatch synchronously in wire order. Never queue a cancel behind its request.
      retain(
        peer.message(data).then(
          ({ matched }) => {
            if (!matched) disconnect(socket, 1003);
          },
          () => disconnect(socket, 1011)
        )
      );
    },
    error(_error, socket) {
      disconnect(socket, 1011);
    },
    close(socket) {
      disconnect(socket);
    },
  };

  async function upgrade(request: Request, server: Server<Connect>, route: WebSocketProjection) {
    const headers = request.headers;
    if (headers.get("host") !== policy.host || headers.get("origin") !== policy.origin)
      return new Response(null, { status: 403 });
    if (
      request.method !== "GET" ||
      headers.get("upgrade")?.toLowerCase() !== "websocket" ||
      !headers
        .get("connection")
        ?.toLowerCase()
        .split(/\s*,\s*/)
        .includes("upgrade") ||
      headers.get("sec-websocket-version") !== "13" ||
      !/^[A-Za-z0-9+/]{22}==$/.test(headers.get("sec-websocket-key") ?? "")
    )
      return new Response(null, { status: 400 });
    const signal = AbortSignal.any([request.signal, ending.signal]);
    try {
      const result = await route.admit(request, signal, policy.maxInFlight);
      if (signal.aborted) {
        if (result instanceof Response) await result.body?.cancel();
        return new Response(null, { status: 503 });
      }
      if (result instanceof Response) return result;
      if (!server.upgrade(request, { data: result })) return new Response(null, { status: 400 });
      return undefined;
    } catch {
      return new Response(null, { status: signal.aborted ? 503 : 500 });
    }
  }

  return {
    websocket,
    fetch(request: Request, server: Server<Connect>) {
      if (ending.signal.aborted) return new Response(null, { status: 503 });
      const protocol = request.headers.get("upgrade");
      if (protocol === null) return http(request);
      const url = new URL(request.url);
      const route = routes.get(url.pathname);
      if (
        !route &&
        !protocol
          .toLowerCase()
          .split(/\s*,\s*/)
          .includes("websocket")
      )
        return http(request);
      if (!route || url.search) return new Response(null, { status: 404 });
      return retain(upgrade(request, server, route));
    },
    async stop(native: () => Promise<void>) {
      ending.abort();
      const stopped = Promise.resolve().then(native);
      for (const socket of peers.keys()) disconnect(socket, 1001);
      // Closing a native peer cancels pending IDs. Their procedures can still be finalizing.
      try {
        await stopped;
      } finally {
        await Promise.allSettled(tasks);
      }
      if (closeFailure !== undefined) throw closeFailure.error;
    },
  };
}
