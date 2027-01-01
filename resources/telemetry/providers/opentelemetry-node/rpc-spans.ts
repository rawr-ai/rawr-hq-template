import {
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  type Tracer,
  trace,
} from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { ATTR_HTTP_RESPONSE_STATUS_CODE } from "@opentelemetry/semantic-conventions";

export interface RpcSpans {
  client(
    signal: AbortSignal | null | undefined,
    send: (parent?: string) => Promise<Response>
  ): Promise<Response>;
  server(parent: string | null, dispatch: () => Promise<Response>): Promise<Response>;
}

/** Keep the native tracer on its own provider and limit propagation to traceparent. */
export function rpcSpans(tracer: Tracer): RpcSpans {
  const wire = new W3CTraceContextPropagator();
  return {
    client(signal, send) {
      return tracer.startActiveSpan("rpc.client", { kind: SpanKind.CLIENT }, (span) =>
        observe(span, 400, signal, () => {
          const carrier: Record<string, string> = {};
          wire.inject(trace.setSpan(ROOT_CONTEXT, span), carrier, defaultTextMapSetter);
          return send(carrier.traceparent);
        })
      );
    },
    server(parent, dispatch) {
      const base =
        parent === null
          ? ROOT_CONTEXT
          : wire.extract(ROOT_CONTEXT, { traceparent: parent }, defaultTextMapGetter);
      return tracer.startActiveSpan("rpc.server", { kind: SpanKind.SERVER }, base, (span) =>
        observe(span, 500, undefined, dispatch)
      );
    },
  };
}

async function observe(
  span: Span,
  errorStatus: number,
  signal: AbortSignal | null | undefined,
  run: () => Promise<Response>
): Promise<Response> {
  try {
    const response = await run();
    span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, response.status);
    if (response.status >= errorStatus) span.setStatus({ code: SpanStatusCode.ERROR });
    return response;
  } catch (error) {
    const cancelled =
      signal?.aborted &&
      (error === signal.reason || (error instanceof Error && error.name === "AbortError"));
    if (!cancelled) span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}
