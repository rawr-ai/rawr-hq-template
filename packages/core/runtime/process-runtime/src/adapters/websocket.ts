import { COMMON_ERROR_STATUSES, ORPCError, os, RPCSerializer } from "@orpc/server";
import { RPCHandler, type WebSocketLike } from "@orpc/server/websocket";
import type { RuntimeServerSource } from "../../../derivation/src/server-source";
import {
  discardStream,
  type NativeServerRequestAssembly,
  type NativeSocketContext,
} from "../server-request";

type Projection = NonNullable<Extract<RuntimeServerSource, { kind: "server/api" }>["webSocket"]>;
type Withdraw = Parameters<NonNullable<Projection["open"]>>[0]["withdraw"];

interface Peer {
  readonly limit: number;
  readonly waiting: Set<() => void>;
  readonly drained: ReturnType<typeof Promise.withResolvers<void>>;
  active: number;
  closed: boolean;
  context?: NativeSocketContext;
}

// A cancelled request frees its slot and its waiter even if acquisition never completes.
function waitForConnection(peer: Peer, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    function resume() {
      peer.waiting.delete(resume);
      signal?.removeEventListener("abort", resume);
      resolve();
    }
    peer.waiting.add(resume);
    signal?.addEventListener("abort", resume, { once: true });
  });
}

/** The host sees transport callbacks. Router, caller and execution state stay on this side. */
export interface WebSocketProjection {
  readonly path: `/${string}`;
  /** The returned connector must return before the first authored withdrawal. */
  admit(
    request: Request,
    signal: AbortSignal,
    maxInFlight: number
  ): Promise<Response | ((peer: WebSocketLike, withdraw: Withdraw) => WebSocketCalls)>;
}

export interface WebSocketCalls {
  readonly ready?: Promise<void>;
  readonly canSend?: () => boolean;
  message(data: string | Uint8Array<ArrayBuffer>): Promise<{ matched: boolean }>;
  close(): Promise<void>;
}

export function lowerWebSocket(
  source: Projection,
  requests: NativeServerRequestAssembly
): WebSocketProjection {
  // Keep peer capacity private. oRPC forwards this initial context through
  // routing. Each invocation receives a fresh set of capabilities.
  const slots = new WeakMap<NativeSocketContext, Peer>();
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
        if (peer.closed) return refuse("BAD_REQUEST");
        if (peer.active === peer.limit) return refuse("TOO_MANY_REQUESTS");
        peer.active++;
        try {
          // A lazy or missing match must not retain an incoming stream queue.
          let body;
          try {
            body = await request.resolveBody();
          } catch {
            return refuse("BAD_REQUEST");
          }
          if ((await discardStream(body)) || request.signal?.aborted) return refuse("BAD_REQUEST");
          if (!peer.context && !peer.closed) await waitForConnection(peer, request.signal);
          if (peer.closed || request.signal?.aborted || !peer.context) return refuse("BAD_REQUEST");
          return await next({
            ...options,
            context: peer.context,
            request: { ...request, resolveBody: async () => body },
          });
        } finally {
          peer.active--;
          if (peer.closed && peer.active === 0) peer.drained.resolve();
        }
      },
    ],
    clientInterceptors: [requests.socketProcedure],
  });
  return Object.freeze<WebSocketProjection>({
    path: source.path,
    async admit(request, signal, maxInFlight) {
      const result = await requests.admitSocket(source.admit, request, signal);
      if (result instanceof Response) return result;
      const { open, canSend } = source;
      if (!open && (result.handoff !== undefined || canSend !== undefined))
        return new Response(null, { status: 403 });
      // Bun retains the connector in socket.data. Empty its private slot on first use.
      let pending: typeof result | undefined = result;
      return (socket, withdraw) => {
        if (!pending) throw new TypeError("A socket admission can open only one peer.");
        const { context: admitted, handoff } = pending;
        pending = undefined;
        const peer: Peer = {
          limit: maxInFlight,
          active: 0,
          closed: false,
          waiting: new Set(),
          drained: Promise.withResolvers<void>(),
        };
        slots.set(admitted, peer);
        const controller = new AbortController();
        const owner =
          open &&
          requests.openSocket(
            open,
            { caller: admitted.caller, signal: controller.signal, withdraw },
            peer.drained.promise,
            handoff
          );
        if (!owner) peer.context = admitted;
        const ready = owner?.ready.then(({ connection }) => {
          controller.signal.throwIfAborted();
          peer.context = { ...admitted, connection };
          for (const resume of peer.waiting) resume();
        });
        let closing: Promise<void> | undefined;
        return {
          ready,
          ...(canSend === undefined
            ? {}
            : {
                canSend() {
                  const connection = peer.context?.connection;
                  return !peer.closed && connection != null && canSend(connection);
                },
              }),
          message: (data) => handler.message(socket, data, { context: admitted }),
          close() {
            if (closing) return closing;
            peer.closed = true;
            if (peer.active === 0) peer.drained.resolve();
            closing = handler.close(socket).finally(() => owner?.done);
            controller.abort();
            for (const resume of peer.waiting) resume();
            return closing;
          },
        };
      };
    },
  });
}
