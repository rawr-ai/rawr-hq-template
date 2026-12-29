import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import type {
  WebSocketCalls,
  WebSocketProjection,
} from "../../process-runtime/src/adapters/websocket";
import { createListenerLifetime } from "./lifetime";

/** Exact public origin and per-peer limits for browser-initiated unary calls. */
export interface WebSocketPolicy {
  /** Exact HTTP origin, or "listener" for the native URL of a direct loopback bind. */
  readonly origin: string;
  /** Concurrent procedures including unfinished descendants. Defaults to 16. */
  readonly maxInFlight?: number;
  /** Maximum incoming message bytes before decoding. Defaults to 1 MiB. */
  readonly maxPayloadLength?: number;
  /** Maximum bytes per encoded reply. Defaults to the resolved maxPayloadLength. */
  readonly maxReplyBytes?: number;
  /** Native Bun backpressure threshold in bytes. Defaults to 1 MiB. */
  readonly backpressureLimit?: number;
}

export function socketPolicy(input: WebSocketPolicy, hostname?: string) {
  const {
    origin: selected,
    maxInFlight = 16,
    maxPayloadLength = 1024 * 1024,
    maxReplyBytes = maxPayloadLength,
    backpressureLimit = 1024 * 1024,
  } = input;
  const origin = selected === "listener" ? undefined : new URL(selected);
  if (!origin) {
    if (hostname !== "127.0.0.1" && hostname !== "::1")
      throw new TypeError("Listener origin requires a direct literal loopback binding.");
  } else if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.origin !== selected ||
    origin.host.includes("*")
  )
    throw new TypeError("WebSocket intake requires an exact public HTTP origin.");
  for (const limit of [maxInFlight, maxPayloadLength, maxReplyBytes, backpressureLimit]) {
    if (!Number.isInteger(limit) || limit <= 0 || limit > 0x7fffffff)
      throw new TypeError("WebSocket limits must be positive 32-bit integers.");
  }
  return {
    authority: origin && { origin: origin.origin, host: origin.host },
    maxInFlight,
    maxPayloadLength,
    maxReplyBytes,
    backpressureLimit,
  };
}

type Connect = Exclude<Awaited<ReturnType<WebSocketProjection["admit"]>>, Response>;
type Socket = ServerWebSocket<Connect>;
type Withdraw = Parameters<Connect>[1];
type CloseDetails = Parameters<Withdraw>[0];
const internalError = { code: 1011, reason: "" };

function closeDetails(details: CloseDetails) {
  try {
    const { code, reason } = details;
    if (
      typeof reason === "string" &&
      Number.isInteger(code) &&
      ([1000, 1001, 1002, 1003, 1007, 1008, 1009, 1011, 1012, 1013, 1014].includes(code) ||
        (code >= 3000 && code <= 4999))
    )
      return { code, reason };
  } catch {
    // Even a throwing accessor cannot prevent the close.
  }
  return internalError;
}

export function webSocketOwner(
  routes: ReadonlyMap<string, WebSocketProjection>,
  policy: ReturnType<typeof socketPolicy>,
  http: (request: Request) => Response | Promise<Response>,
  lifetime = createListenerLifetime()
) {
  const { signal: ending, retain } = lifetime;
  const peers = new Map<Socket, WebSocketCalls>();
  let closeFailure: { error: unknown } | undefined;

  async function closePeer(peer: WebSocketCalls) {
    try {
      await peer.close();
    } catch (error) {
      closeFailure ??= { error };
    }
  }

  function disconnect(socket: Socket, peer: WebSocketCalls, details?: CloseDetails) {
    if (peers.get(socket) !== peer) return;
    // Invalidate this exact peer before abort listeners, finalizers or close details can run.
    peers.delete(socket);
    // Abort listeners can mutate the caller's object or withdraw again.
    const close = details === undefined ? undefined : closeDetails(details);
    retain(closePeer(peer));
    if (!close) return;
    try {
      socket.close(close.code, close.reason);
    } catch (error) {
      closeFailure ??= { error };
    }
  }

  const websocket: WebSocketHandler<Connect> = {
    maxPayloadLength: policy.maxPayloadLength,
    backpressureLimit: policy.backpressureLimit,
    closeOnBackpressureLimit: true,
    open(socket) {
      if (ending.aborted) return socket.close(1001);
      const peer: WebSocketCalls = socket.data(
        {
          send(data) {
            if (ending.aborted || peers.get(socket) !== peer) return;
            if (Buffer.byteLength(data) > policy.maxReplyBytes)
              return disconnect(socket, peer, { code: 1009, reason: "" });
            try {
              if (peer.canSend) {
                const decision: unknown = peer.canSend();
                if (decision !== true) {
                  if (decision === false)
                    return disconnect(socket, peer, { code: 1008, reason: "" });
                  // An untyped async predicate cannot authorize a send. Observe its rejection.
                  void Promise.resolve(decision).catch(() => {});
                  return disconnect(socket, peer, internalError);
                }
              }
              // A synchronous decision can itself withdraw the peer.
              if (ending.aborted || peers.get(socket) !== peer) return;
              // Bun has already queued -1. Replaying on drain would duplicate the reply.
              if (socket.send(data) === 0) disconnect(socket, peer, internalError);
            } catch {
              disconnect(socket, peer, internalError);
            }
          },
        },
        (details) => disconnect(socket, peer, details ?? internalError)
      );
      peers.set(socket, peer);
      if (peer.ready) retain(peer.ready.catch(() => disconnect(socket, peer, internalError)));
    },
    message(socket, data) {
      const peer = peers.get(socket);
      if (!peer) return;
      // Dispatch synchronously in wire order. Never queue a cancel behind its request.
      retain(
        peer.message(data).then(
          ({ matched }) => {
            if (!matched) disconnect(socket, peer, { code: 1003, reason: "" });
          },
          () => disconnect(socket, peer, internalError)
        )
      );
    },
    error(_error, socket) {
      const peer = peers.get(socket);
      if (peer) disconnect(socket, peer, internalError);
    },
    close(socket) {
      const peer = peers.get(socket);
      if (peer) disconnect(socket, peer);
    },
  };

  function upgrade(request: Request, server: Server<Connect>, route: WebSocketProjection) {
    const headers = request.headers;
    const { host, origin } = policy.authority ?? server.url;
    if (headers.get("host") !== host || headers.get("origin") !== origin)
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
    return lifetime.admit(
      request,
      (signal) => route.admit(request, signal, policy.maxInFlight),
      (result) =>
        server.upgrade(request, { data: result }) ? undefined : new Response(null, { status: 400 })
    );
  }

  return {
    websocket,
    fetch(request: Request, server: Server<Connect>) {
      if (ending.aborted) return new Response(null, { status: 503 });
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
      if (!route || url.href.includes("?")) return new Response(null, { status: 404 });
      return upgrade(request, server, route);
    },
    async stop(native: () => Promise<void>) {
      await lifetime.stop(native, () => {
        for (const [socket, peer] of peers) disconnect(socket, peer, { code: 1001, reason: "" });
      });
      if (closeFailure !== undefined) throw closeFailure.error;
    },
  };
}
