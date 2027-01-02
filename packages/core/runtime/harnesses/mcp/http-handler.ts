import { Context } from "effect";
import { McpHttpBinding } from "../../definition/src/server-mcp-caller";
import { createMcpHttpExchange } from "../../process-runtime/src/mcp-payload";
import { createOwnerStop } from "../src/native-contract";

type Admission = true | Response | McpHttpBinding;
export type Admit = (request: Request, signal: AbortSignal) => Admission | Promise<Admission>;

export type HttpEndpoint = {
  readonly path: `/${string}`;
  readonly allowedOrigins?: readonly string[];
  readonly allowSessionTermination?: boolean;
  readonly maxSessions?: number;
};

export type HttpHandlerTransport = HttpEndpoint & {
  readonly kind: "http-handler";
  /**
   * Install one route and return its removal. The host checks authority and limits.
   * Read the original body to completion or await the first cancellation before
   * releasing host capacity. Stopping this mount leaves the listener running.
   */
  readonly attach: (route: {
    readonly path: HttpEndpoint["path"];
    readonly handle: (
      request: Request,
      options: { readonly admit: Admit; readonly signal?: AbortSignal }
    ) => Promise<Response>;
  }) => () => void | Promise<void>;
};

export function checkEndpoint(request: Request, endpoint: HttpEndpoint) {
  if (new URL(request.url).pathname !== endpoint.path) return new Response(null, { status: 404 });
  const origin = request.headers.get("origin");
  if (origin !== null && !endpoint.allowedOrigins?.includes(origin))
    return new Response(null, { status: 403 });
}

export async function admitHttp(request: Request, signal: AbortSignal, admit: Admit) {
  if (signal.aborted) return new Response(null, { status: 503 });
  if (typeof admit !== "function") return new Response(null, { status: 403 });
  const decision = await admit(request, signal);
  if (decision instanceof Response) return decision;
  if (decision !== true && !(decision instanceof McpHttpBinding))
    return new Response(null, { status: 403 });
  return McpHttpBinding.context(decision);
}

/** Only a refusal that reaches the host transfers ownership of its body. */
export async function discardAdmission(
  decision: Response | Context.Context<never>,
  reason: unknown
) {
  if (decision instanceof Response) await decision.body?.cancel(reason);
  return new Response(null, { status: 503 });
}

/** Hold one request until its last observable body operation and its service work settle. */
export function attachHttp(
  transport: HttpHandlerTransport,
  dispatch: (request: Request, context: Context.Context<never>) => Promise<Response>,
  owner: AbortController
) {
  const pending = new Set<Promise<void>>();
  let attached = false;
  const detach = transport.attach({
    path: transport.path,
    async handle(request, options) {
      if (!attached || owner.signal.aborted) return new Response(null, { status: 503 });
      const refusal = checkEndpoint(request, transport);
      if (refusal) return refusal;
      const local = new AbortController();
      const signals = [request.signal, owner.signal, local.signal];
      if (options?.signal) signals.push(options.signal);
      const signal = AbortSignal.any(signals);
      const exchange = createMcpHttpExchange();
      const done = Promise.withResolvers<void>();
      pending.add(done.promise);
      const release = () => {
        pending.delete(done.promise);
        done.resolve();
      };
      const finish = () => exchange.closeAndDrain().finally(release);
      try {
        const caller = await admitHttp(request, signal, options?.admit);
        if (signal.aborted) {
          const refused = await discardAdmission(caller, signal.reason);
          release();
          return refused;
        }
        if (caller instanceof Response) {
          release();
          return caller;
        }
        const response = await dispatch(
          new Request(request, { signal }),
          Context.merge(caller, exchange.context)
        );
        if (signal.aborted) {
          await response.body?.cancel(signal.reason);
          signal.throwIfAborted();
        }
        if (!response.body) {
          await finish();
          signal.throwIfAborted();
          return response;
        }
        return new Response(forward(response.body, signal, local, finish), response);
      } catch (error) {
        local.abort(error);
        await finish();
        throw error;
      }
    },
  });
  if (typeof detach !== "function")
    throw new TypeError("MCP attachment requires a detach function.");
  attached = true;
  return async () => {
    attached = false;
    owner.abort();
    try {
      await detach();
    } finally {
      await Promise.all(pending);
    }
  };
}

// Keep the native reader reachable from stop even when the host has locked
// the outer body and never pulls. Only the first cancel waits for source cleanup.
function forward(
  body: NonNullable<Response["body"]>,
  signal: AbortSignal,
  local: AbortController,
  finish: () => Promise<void>
) {
  const reader = body.getReader();
  let onAbort: () => void;
  const end = createOwnerStop(async () => {
    try {
      if (signal.aborted) await reader.cancel(signal.reason);
    } finally {
      signal.removeEventListener("abort", onAbort);
      reader.releaseLock();
      await finish();
    }
  });
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        onAbort = () => {
          void end().then(
            () => controller.error(signal.reason),
            (error) => controller.error(error)
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
      },
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) await end();
          // Native cancellation can look like EOF, including during the join.
          signal.throwIfAborted();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          local.abort(error);
          await end();
          throw error;
        }
      },
      cancel(reason) {
        local.abort(reason);
        return end();
      },
    },
    { highWaterMark: 0 }
  );
}
