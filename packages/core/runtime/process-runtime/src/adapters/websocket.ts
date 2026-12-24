import { COMMON_ERROR_STATUSES, ORPCError, os, RPCSerializer } from "@orpc/server";
import { RPCHandler, type WebSocketLike } from "@orpc/server/websocket";
import type { RuntimeServerSource } from "../../../derivation/src/server-source";
import {
  discardStream,
  type NativeServerRequestAssembly,
  type NativeSocketContext,
} from "../server-request";

type Projection = NonNullable<Extract<RuntimeServerSource, { kind: "server/api" }>["webSocket"]>;

/** The host sees transport callbacks. Router, caller and execution state stay on this side. */
export interface WebSocketProjection {
  readonly path: `/${string}`;
  admit(
    request: Request,
    signal: AbortSignal,
    maxInFlight: number
  ): Promise<Response | ((peer: WebSocketLike) => WebSocketCalls)>;
}

export interface WebSocketCalls {
  message(data: string | Uint8Array<ArrayBuffer>): Promise<{ matched: boolean }>;
  close(): Promise<void>;
}

export function lowerWebSocket(
  source: Projection,
  requests: NativeServerRequestAssembly
): WebSocketProjection {
  // Keep peer capacity private. oRPC forwards this initial context through
  // routing. Each invocation receives a fresh set of capabilities.
  const slots = new WeakMap<NativeSocketContext, { free: number }>();
  const serializer = new RPCSerializer();
  function refuse(code: "BAD_REQUEST" | "TOO_MANY_REQUESTS") {
    // The native procedure error handler runs only after a successful match.
    return {
      matched: true as const,
      response: {
        status: COMMON_ERROR_STATUSES[code],
        headers: {},
        body: serializer.serialize(new ORPCError(code).toJSON()),
      },
    };
  }
  const router = source.router(os.$context<NativeSocketContext>());
  const handler = new RPCHandler<NativeSocketContext>(router, {
    serializer,
    routingInterceptors: [
      async ({ next, request, ...options }) => {
        const peer = slots.get(options.context);
        if (!peer) throw new TypeError("A socket call requires its admitted peer.");
        if (peer.free === 0) return refuse("TOO_MANY_REQUESTS");
        peer.free--;
        try {
          // A lazy or missing match must not retain an incoming stream queue.
          let body;
          try {
            body = await request.resolveBody();
          } catch {
            return refuse("BAD_REQUEST");
          }
          if ((await discardStream(body)) || request.signal?.aborted) return refuse("BAD_REQUEST");
          return await next({ ...options, request: { ...request, resolveBody: async () => body } });
        } finally {
          peer.free++;
        }
      },
    ],
    clientInterceptors: [requests.socketProcedure],
  });
  return Object.freeze<WebSocketProjection>({
    path: source.path,
    async admit(request, signal, maxInFlight) {
      const admitted = await requests.admitSocket(source.admit, request, signal);
      if (admitted instanceof Response) return admitted;
      slots.set(admitted, { free: maxInFlight });
      return (peer) => ({
        message: (data) => handler.message(peer, data, { context: admitted }),
        close: () => handler.close(peer),
      });
    },
  });
}
